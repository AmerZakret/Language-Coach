// Test-only direct IAM negative probe. Never an application deletion actuator.
// DELETE targets only a fresh nonexistent synthetic key, so a broken policy
// fails this probe without deleting stored bytes or creating a delete marker
// on a referenced object. Both namespace/bucket denials are checked separately.
const { createHash, createHmac, randomUUID } = require("node:crypto"),
  { request } = require("node:http"),
  fs = require("node:fs");
const hash = (x) => createHash("sha256").update(x).digest("hex"),
  hmac = (k, v) => createHmac("sha256", k).update(v).digest();
function negative(method, key, credentials) {
  const host = "object-store:8333",
    date = new Date().toISOString().replace(/[:-]|\.\d{3}/g, ""),
    day = date.slice(0, 8),
    payload = hash("");
  const headers = { host, "x-amz-content-sha256": payload, "x-amz-date": date },
    signed = Object.keys(headers).sort().join(";"),
    scope = day + "/us-east-1/s3/aws4_request";
  const canonical = [
    method,
    key,
    "",
    Object.keys(headers)
      .sort()
      .map((k) => k + ":" + headers[k] + "\n")
      .join(""),
    signed,
    payload,
  ].join("\n");
  const signing = hmac(
    hmac(hmac(hmac("AWS4" + credentials.secretKey, day), "us-east-1"), "s3"),
    "aws4_request",
  );
  headers.authorization = [
    "AWS4-HMAC-SHA256 Credential=",
    credentials.accessKey,
    "/",
    scope,
    ", SignedHeaders=",
    signed,
    ", Signature=",
    createHmac("sha256", signing)
      .update(
        "AWS4-HMAC-SHA256\n" + date + "\n" + scope + "\n" + hash(canonical),
      )
      .digest("hex"),
  ].join("");
  return new Promise((resolve, reject) => {
    const q = request(
      { hostname: "object-store", port: 8333, path: key, method, headers },
      (r) => {
        r.resume();
        r.on("end", () => resolve(r.statusCode));
      },
    );
    q.setTimeout(3000, () => q.destroy(Error("PROBE_TIMEOUT")));
    q.on("error", reject);
    q.end();
  });
}
module.exports = async function probe() {
  if (
    process.env.APPLICATION_PG_DISPOSABLE !== "true" ||
    process.env.NODE_ENV === "production"
  )
    throw Error("DISPOSABLE_REQUIRED");
  const c = JSON.parse(
    fs.readFileSync("/effects/synthetic-credentials.json", "utf8"),
  ).a;
  const name = randomUUID() + ".png",
    base =
      "/language-coach-wp2-a/wp2-objects-a/synthetic-m4b/11111111-1111-4111-8111-111111111111/1/";
  const results = {
    deleteMissing: await negative("DELETE", base + name, c),
    crossBucketRead: await negative(
      "GET",
      "/language-coach-wp2-b/control/identity.json",
      c,
    ),
    crossNamespaceRead: await negative(
      "GET",
      base.replace("wp2-objects-a", "wp2-objects-b") + name,
      c,
    ),
  };
  console.log("REAL_DIRECT_SEAWEED_IAM_DENIALS", JSON.stringify(results));
  if (Object.values(results).some((s) => s !== 403))
    throw Error("RUNTIME_IAM_DENIAL_MISSING");
};
