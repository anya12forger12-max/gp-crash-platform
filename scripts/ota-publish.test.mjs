import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { crc32, createZip, run, safeFilename, s3Authorization } from "./ota-publish.mjs";

test("crc32 matches the well-known digest for 'hello'", () => {
  assert.equal(crc32(Buffer.from("hello")), 0x3610a686);
});

test("the zip writer is deterministic and keeps file bytes intact", () => {
  const files = [
    { name: "index.html", data: Buffer.from("<html>ok</html>") },
    { name: "assets/app.js", data: Buffer.from("console.log(1)") },
  ];
  const first = createZip(files);
  const second = createZip(files);
  assert.deepEqual(first, second);
  assert.match(first.toString("latin1"), /index\.html/);
  assert.match(first.toString("latin1"), /assets\/app\.js/);
  assert.match(first.toString("latin1"), /console\.log\(1\)/);
});

test("bundle filenames satisfy the OTA service's safety rule", () => {
  assert.equal(safeFilename("1.2.3"), "web-1.2.3.zip");
  assert.equal(safeFilename("1.2.3+build.4"), "web-1.2.3-build.4.zip");
  assert.throws(() => safeFilename("../escape"), /unsafe/);
});

test("SigV4 headers stay scoped to one PUT and never include the secret", () => {
  const signed = s3Authorization({
    endpoint: "https://cdn.example.com",
    bucket: "bundles",
    key: "web-1.2.3.zip",
    region: "us-east-1",
    accessKey: "AKIAEXAMPLE",
    secretKey: "top-secret-value",
    payloadHash: "a".repeat(64),
    amzDate: "20260101T000000Z",
  });
  assert.equal(signed.url, "https://cdn.example.com/bundles/web-1.2.3.zip");
  assert.match(signed.headers.authorization, /Credential=AKIAEXAMPLE\/20260101\/us-east-1\/s3\/aws4_request/);
  assert.ok(!JSON.stringify(signed.headers).includes("top-secret-value"));
});

test("SigV4 keeps an endpoint path prefix exactly once", () => {
  const signed = s3Authorization({
    endpoint: "https://cdn.example.com/s3",
    bucket: "bundles",
    key: "web-1.2.3.zip",
    region: "us-east-1",
    accessKey: "AKIAEXAMPLE",
    secretKey: "top-secret-value",
    payloadHash: "a".repeat(64),
    amzDate: "20260101T000000Z",
  });
  assert.equal(signed.url, "https://cdn.example.com/s3/bundles/web-1.2.3.zip");
  assert.match(signed.headers.authorization, /Credential=AKIAEXAMPLE\/20260101\/us-east-1\/s3\/aws4_request/);
});

test("dry run produces a checksummed zip without a token or network", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gp-ota-"));
  const dist = path.join(dir, "dist");
  const out = path.join(dir, "bundles");
  try {
    writeFileSync(path.join(dir, "index.html"), "<html>");
    writeFileSync(path.join(dir, "app.js"), "app");
    const manifest = await run(
      ["--skip-build", "--dry-run", "--version", "1.2.3", "--dist", dir, "--out", out],
      { OTA_SERVICE_TOKEN: "must-not-be-used" },
    );
    assert.equal(manifest.version, "1.2.3");
    assert.equal(
      manifest.minNativeVersion,
      JSON.parse(readFileSync(path.resolve("apps/mobile/package.json"), "utf8")).version,
      "the publisher must gate on the APK version, not a hardcoded 1.0.0",
    );
    assert.equal(manifest.fileCount, 2);
    const zip = readFileSync(path.join(out, manifest.filename));
    assert.equal(manifest.checksum, createHash("sha256").update(zip).digest("hex"));
    const written = JSON.parse(readFileSync(path.join(out, `${manifest.filename}.json`), "utf8"));
    assert.equal(written.checksum, manifest.checksum);
    assert.ok(!JSON.stringify(written).includes("must-not-be-used"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a real publish registers the checksum and activates only when asked", async () => {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: JSON.parse(raw || "{}") });
      res.writeHead(req.method === "POST" ? 201 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify({ request_id: "test", success: true, data: { id: 7 } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const dir = mkdtempSync(path.join(tmpdir(), "gp-ota-publish-"));
  try {
    const bundleDir = path.join(dir, "bundles");
    writeFileSync(path.join(dir, "index.html"), "<html>ok</html>");
    const manifest = await run(
      [
        "--skip-build",
        "--activate",
        "--version",
        "2.0.0",
        "--dist",
        dir,
        "--out",
        path.join(dir, "out"),
      ],
      {
        OTA_URL: `http://127.0.0.1:${server.address().port}`,
        OTA_SERVICE_TOKEN: "super-secret-token",
        OTA_BUNDLE_DIR: bundleDir,
      },
    );
    assert.ok(existsSync(path.join(bundleDir, manifest.filename)));
    assert.equal(requests.length, 2);
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].url, "/internal/bundles");
    assert.equal(requests[0].headers["x-service-token"], "super-secret-token");
    assert.equal(requests[0].body.checksum, manifest.checksum);
    assert.equal(requests[0].body.filename, manifest.filename);
    assert.equal(requests[1].method, "PATCH");
    assert.equal(requests[1].url, "/internal/bundles/7");
    assert.deepEqual(requests[1].body, { active: true });
    assert.ok(!JSON.stringify(manifest).includes("super-secret-token"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a retried --activate reuses a matching duplicate registration", async () => {
  const requests = [];
  let registered;
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      requests.push({ method: req.method, url: req.url, body });
      if (req.method === "POST" && req.url === "/internal/bundles") {
        registered = body;
        res.writeHead(409, { "content-type": "application/json" });
        res.end(
          JSON.stringify({ request_id: "test", success: false, error: { code: "DUPLICATE", message: "version already registered" } }),
        );
        return;
      }
      if (req.method === "GET" && req.url === "/internal/bundles") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            request_id: "test",
            success: true,
            data: {
              items: [
                {
                  id: 12,
                  version: registered.version,
                  checksum: registered.checksum,
                  bundleUrl: `https://cdn.example.com/${registered.filename}`,
                },
              ],
            },
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ request_id: "test", success: true, data: { id: 12 } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const dir = mkdtempSync(path.join(tmpdir(), "gp-ota-retry-"));
  try {
    writeFileSync(path.join(dir, "index.html"), "<html>retry</html>");
    const manifest = await run(
      ["--skip-build", "--activate", "--version", "4.0.0", "--dist", dir, "--out", path.join(dir, "out")],
      {
        OTA_URL: `http://127.0.0.1:${server.address().port}`,
        OTA_SERVICE_TOKEN: "retry-token",
        OTA_BUNDLE_DIR: path.join(dir, "out"),
      },
    );
    assert.deepEqual(
      requests.map(({ method, url }) => `${method} ${url}`),
      ["POST /internal/bundles", "GET /internal/bundles", "PATCH /internal/bundles/12"],
    );
    assert.equal(requests[2].body.active, true);
    assert.ok(!JSON.stringify(manifest).includes("retry-token"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a duplicate OTA version with different bytes is not activated", async () => {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      requests.push(`${req.method} ${req.url}`);
      if (req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            request_id: "test",
            success: true,
            data: {
              items: [
                {
                  id: 13,
                  version: "5.0.0",
                  checksum: "f".repeat(64),
                  bundleUrl: "https://cdn.example.com/web-5.0.0.zip",
                },
              ],
            },
          }),
        );
        return;
      }
      res.writeHead(409, { "content-type": "application/json" });
      res.end(
        JSON.stringify({ request_id: "test", success: false, error: { code: "DUPLICATE", message: "version already registered" } }),
      );
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const dir = mkdtempSync(path.join(tmpdir(), "gp-ota-mismatch-"));
  try {
    writeFileSync(path.join(dir, "index.html"), "<html>mismatch</html>");
    await assert.rejects(
      run(
        ["--skip-build", "--activate", "--version", "5.0.0", "--dist", dir, "--out", path.join(dir, "out")],
        {
          OTA_URL: `http://127.0.0.1:${server.address().port}`,
          OTA_SERVICE_TOKEN: "retry-token",
          OTA_BUNDLE_DIR: path.join(dir, "out"),
        },
      ),
      /different content/,
    );
    assert.deepEqual(requests, ["POST /internal/bundles", "GET /internal/bundles"]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("S3 publishing uploads the zip bytes that the manifest checksum describes", async () => {
  const uploads = [];
  const registrations = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      if (req.method === "PUT") {
        uploads.push({ url: req.url, headers: req.headers, body });
      } else {
        registrations.push({ url: req.url, body: JSON.parse(body.toString("utf8") || "{}") });
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ request_id: "test", success: true, data: { id: 9 } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const dir = mkdtempSync(path.join(tmpdir(), "gp-ota-s3-"));
  try {
    writeFileSync(path.join(dir, "index.html"), "<html>s3</html>");
    const out = path.join(dir, "out");
    const base = `http://127.0.0.1:${server.address().port}`;
    const manifest = await run(
      ["--skip-build", "--version", "3.0.0", "--dist", dir, "--out", out],
      {
        OTA_URL: base,
        OTA_SERVICE_TOKEN: "registration-token",
        OTA_S3_ENDPOINT: base,
        OTA_S3_BUCKET: "bundles",
        OTA_S3_ACCESS_KEY_ID: "AKIAEXAMPLE",
        OTA_S3_SECRET_ACCESS_KEY: "signing-secret",
      },
    );
    const writtenZip = readFileSync(path.join(out, manifest.filename));
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].url, `/bundles/${manifest.filename}`);
    assert.deepEqual(uploads[0].body, writtenZip);
    assert.equal(uploads[0].headers["x-amz-content-sha256"], manifest.checksum);
    assert.equal(createHash("sha256").update(uploads[0].body).digest("hex"), manifest.checksum);
    assert.equal(registrations.length, 1);
    assert.equal(registrations[0].body.checksum, manifest.checksum);
    assert.ok(!JSON.stringify(manifest).includes("registration-token"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});
