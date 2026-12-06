const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");

// cdn.cocoapods.org 301s every Specs request to cdn.jsdelivr.net, which this
// network resets. The same tree is served by fastly.jsdelivr.net, so this
// process exposes the CDN layout on localhost: everything under /Specs is
// fetched from the fastly edge, index files come from the origin.
const CACHE = path.join(path.resolve(__dirname, "../.."), ".t3/cocoapods-cache");
fs.mkdirSync(CACHE, { recursive: true });

const upstreamFor = (urlPath) =>
  urlPath.startsWith("/Specs/")
    ? `https://fastly.jsdelivr.net/cocoa${urlPath}`
    : `https://cdn.cocoapods.org${urlPath}`;

let inFlight = 0;
const queue = [];
const schedule = (task) =>
  new Promise((resolve, reject) => {
    queue.push({ task, resolve, reject });
    pump();
  });
const pump = () => {
  while (inFlight < 8 && queue.length > 0) {
    const { task, resolve, reject } = queue.shift();
    inFlight += 1;
    task()
      .then(resolve, reject)
      .finally(() => {
        inFlight -= 1;
        pump();
      });
  }
};

const get = (url, redirects = 0) =>
  new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error("too many redirects"));
    https
      .get(url, { headers: { "user-agent": "CocoaPods/1.17.0" } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          resolve(get(new URL(res.headers.location, url).toString(), redirects + 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`${res.statusCode} ${url}`));
          return;
        }
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({ body: Buffer.concat(chunks), type: res.headers["content-type"] }),
        );
      })
      .on("error", reject);
  });

const server = http.createServer(async (req, res) => {
  const urlPath = decodeURIComponent(req.url.split("?")[0]);
  const cached = path.join(CACHE, urlPath.replace(/^\/+/, ""));
  try {
    if (fs.existsSync(cached)) {
      res.writeHead(200, {
        "content-type": cached.endsWith(".txt") ? "text/plain" : "application/json",
      });
      fs.createReadStream(cached).pipe(res);
      return;
    }
    const { body, type } = await schedule(async () => {
      let lastError;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          return await get(upstreamFor(urlPath));
        } catch (error) {
          lastError = error;
          await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
        }
      }
      throw lastError;
    });
    fs.mkdirSync(path.dirname(cached), { recursive: true });
    fs.writeFileSync(cached, body);
    res.writeHead(200, { "content-type": type || "application/octet-stream" });
    res.end(body);
  } catch (error) {
    res.writeHead(502, { "content-type": "text/plain" });
    res.end(String(error));
  }
});

server.listen(8900, "127.0.0.1", () => console.log("cocoapods mirror on 8900"));
