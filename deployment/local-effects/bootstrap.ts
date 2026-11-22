// Only the disposable core network receives bootstrap credentials.
import { readFileSync } from "node:fs";
import {
  S3ObjectStorage,
  storageIdentityBody,
  type ObjectConfig,
} from "../../lingua_ai_backend/src/community/object-storage";
async function main() {
  if (
    process.env.APPLICATION_PG_DISPOSABLE !== "true" ||
    process.env.NODE_ENV === "production"
  )
    throw Error("DISPOSABLE_REQUIRED");
  if (process.argv.includes("--security-probe")) {
    await require("./security-probe.cjs")();
    return;
  }
  const credentials = JSON.parse(
    readFileSync("/effects/synthetic-credentials.json", "utf8"),
  ).admin;
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      for (const tenant of ["a", "b"]) {
        const c: ObjectConfig = {
          endpoint: "http://object-store:8333",
          bucket: "language-coach-wp2-" + tenant,
          namespace: "wp2-objects-" + tenant,
          environment: "synthetic-m4b",
          storageIdentity: "wp2-object-store" + (tenant === "a" ? "" : "-b"),
          ...credentials,
          timeout: 1000,
        };
        const s = new S3ObjectStorage(c);
        await s.request("PUT").catch((e) => {
          if (e.status !== 409) throw e;
        });
        await s.request(
          "PUT",
          "",
          { versioning: "" },
          Buffer.from(
            '<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>Enabled</Status></VersioningConfiguration>',
          ),
          { "content-type": "application/xml" },
        );
        await s
          .request(
            "PUT",
            "control/identity.json",
            {},
            Buffer.from(storageIdentityBody(c)),
            { "content-type": "application/json", "if-none-match": "*" },
          )
          .catch((e) => {
            if (e.status !== 412) throw e;
          });
        await s.verifyIdentity();
      }
      console.log("REAL_SEAWEED_BOOTSTRAP_VERIFIED");
      return;
    } catch (e) {
      if (attempt === 29) {
        const x = e as { name?: string; status?: number; message?: string };
        console.error(
          "BOOTSTRAP_FAILURE",
          x.name,
          x.status,
          x.message === "OBJECT_STORAGE_UNAVAILABLE"
            ? "OBJECT_STORAGE_UNAVAILABLE"
            : "CONFIGURATION_OR_IDENTITY",
        );
        throw e;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}
void main().catch(() => {
  console.error("WP2_STORAGE_BOOTSTRAP_FAILED");
  process.exitCode = 1;
});
