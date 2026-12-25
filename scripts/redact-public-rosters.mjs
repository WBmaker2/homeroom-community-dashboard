// Removes student and class names from activities published before schema 3.
// Counts documents by default and changes them only with --apply. Never prints names.
import { pathToFileURL } from "node:url";

const APP_ID = "homeroom-community-dashboard";
const PUBLIC_SCHEMA_VERSION = 3;
const DEFAULT_COLLECTION = "homeroomPublicActivities";
const FIRESTORE_ROOT = "https://firestore.googleapis.com/v1";

export function redactActivityDocument(document) {
  const fields = document.fields ?? {};

  if (fields.app?.stringValue !== APP_ID) {
    return { status: "foreign" };
  }

  let payload;
  try {
    payload = JSON.parse(fields.payload?.stringValue);
  } catch {
    return { status: "unreadable" };
  }

  const homeroomClass = payload?.homeroomClass;
  if (!homeroomClass || !Array.isArray(homeroomClass.students)) {
    return { status: "unreadable" };
  }

  // Without an owner nobody can manage the activity, so it stays on its unserved schema.
  const schemaVersion = fields.teacherUid?.stringValue
    ? PUBLIC_SCHEMA_VERSION
    : Number(fields.schemaVersion?.integerValue);
  const redactedPayload = JSON.stringify({
    ...payload,
    schemaVersion,
    homeroomClass: {
      classId: homeroomClass.classId,
      status: homeroomClass.status,
      students: homeroomClass.students.map(({ studentId, studentNumber }) => ({
        studentId,
        studentNumber,
      })),
    },
  });

  if (
    redactedPayload === fields.payload.stringValue &&
    String(schemaVersion) === fields.schemaVersion?.integerValue
  ) {
    return { status: "clean" };
  }

  return {
    status: "redact",
    fields: {
      schemaVersion: { integerValue: String(schemaVersion) },
      payload: { stringValue: redactedPayload },
    },
  };
}

export async function redactPublicRosters({
  projectId,
  token,
  apply,
  collection = DEFAULT_COLLECTION,
  fetchImpl = fetch,
}) {
  const summary = { total: 0, redact: 0, clean: 0, unreadable: 0, foreign: 0, failed: 0 };
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  let pageToken = "";

  do {
    const query = new URLSearchParams({ pageSize: "100" });
    if (pageToken) {
      query.set("pageToken", pageToken);
    }

    const response = await fetchImpl(
      `${FIRESTORE_ROOT}/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${encodeURIComponent(collection)}?${query}`,
      { headers },
    );
    if (!response.ok) {
      throw new Error(`Could not list activities (HTTP ${response.status})`);
    }

    const page = await response.json();
    for (const document of page.documents ?? []) {
      const result = redactActivityDocument(document);
      summary.total += 1;
      summary[result.status] += 1;

      if (!apply || result.status !== "redact") {
        continue;
      }

      const update = new URLSearchParams([
        ["updateMask.fieldPaths", "schemaVersion"],
        ["updateMask.fieldPaths", "payload"],
        ["currentDocument.updateTime", document.updateTime],
      ]);
      const documentPath = document.name.split("/").map(encodeURIComponent).join("/");
      const write = await fetchImpl(`${FIRESTORE_ROOT}/${documentPath}?${update}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ fields: result.fields }),
      });

      if (!write.ok) {
        summary.failed += 1;
      }
    }

    pageToken = page.nextPageToken ?? "";
  } while (pageToken);

  return summary;
}

async function main(args) {
  const readOption = (name) => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
  };
  const projectId = readOption("--project");
  const token = process.env.FIRESTORE_ACCESS_TOKEN;
  const apply = args.includes("--apply");

  if (!projectId || !token) {
    throw new Error("Set FIRESTORE_ACCESS_TOKEN and pass --project <id>. Add --apply to write.");
  }

  const summary = await redactPublicRosters({
    projectId,
    token,
    apply,
    collection: readOption("--collection"),
  });
  console.log(apply ? "Applied" : "Dry run, nothing changed", summary);

  if (summary.failed > 0 || summary.unreadable > 0) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
