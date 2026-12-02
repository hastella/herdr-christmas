// Prints the local dev servers that answer, as JSON: [{ "url": "http://localhost:5173", "title": "..." }]
"use strict";
const http = require("http");

const PORTS = [5173, 5174, 3000, 3001, 4200, 4321, 5000, 8000, 8080, 8081, 19006];

function probe(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/", timeout: 600 }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d) => { if (body.length < 20000) body += d; });
      res.on("end", () => {
        const title = /<title[^>]*>([^<]*)<\/title>/i.exec(body)?.[1]?.trim() || "";
        resolve({ url: `http://localhost:${port}`, title, status: res.statusCode });
      });
    });
    req.on("timeout", () => { req.destroy(); resolve(null); });
    req.on("error", () => resolve(null));
  });
}

Promise.all(PORTS.map(probe)).then((r) => console.log(JSON.stringify(r.filter(Boolean))));
