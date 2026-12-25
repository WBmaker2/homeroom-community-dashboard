import { describe, expect, it, vi } from "vitest";
import { redactActivityDocument, redactPublicRosters } from "../../scripts/redact-public-rosters.mjs";
import { sampleActivities, sampleClass } from "../data/sampleClass";
import { parseCloudActivitySnapshot } from "../domain/cloudParticipation";

const APP = "homeroom-community-dashboard";

function createStoredDocument(code: string, schemaVersion: 1 | 2) {
  const teacher = schemaVersion === 2 ? { teacherUid: "uid-teacher-1" } : {};
  const payload = {
    app: APP,
    schemaVersion,
    teacherId: "T-ABCDEFGH",
    ...teacher,
    publishedAt: "2026-05-05T10:00:00.000Z",
    homeroomClass: {
      classId: sampleClass.classId,
      name: sampleClass.name,
      status: sampleClass.status,
      students: sampleClass.students.map(({ studentId, studentNumber, displayName }) => ({
        studentId,
        studentNumber,
        displayName,
      })),
    },
    activity: { ...sampleActivities[0]!, code },
  };

  return {
    name: `projects/p/databases/(default)/documents/homeroomPublicActivities/${code}`,
    updateTime: "2026-05-05T10:00:00.000000Z",
    fields: {
      app: { stringValue: APP },
      schemaVersion: { integerValue: String(schemaVersion) },
      ...(schemaVersion === 2 ? { teacherUid: { stringValue: "uid-teacher-1" } } : {}),
      payload: { stringValue: JSON.stringify(payload) },
    },
  };
}

describe("stored public roster cleanup", () => {
  it("turns an owned document into a name-free activity students can still open", () => {
    const result = redactActivityDocument(createStoredDocument("CODE-1", 2));

    expect(result.status).toBe("redact");
    const payload = JSON.parse(result.fields!.payload.stringValue);
    expect(result.fields!.schemaVersion).toEqual({ integerValue: "3" });
    expect(parseCloudActivitySnapshot(payload)?.activity.code).toBe("CODE-1");
    expect(payload.homeroomClass).not.toHaveProperty("name");
    expect(payload.homeroomClass.students[0]).toEqual({
      studentId: sampleClass.students[0]!.studentId,
      studentNumber: sampleClass.students[0]!.studentNumber,
    });
  });

  it("removes names from an ownerless document without making it public again", () => {
    const result = redactActivityDocument(createStoredDocument("CODE-1", 1));

    expect(result.fields!.schemaVersion).toEqual({ integerValue: "1" });
    expect(result.fields!.payload.stringValue).not.toContain("displayName");
  });

  it("does nothing to a document that was already cleaned", () => {
    const document = createStoredDocument("CODE-1", 2);
    const { fields } = redactActivityDocument(document);

    expect(
      redactActivityDocument({ ...document, fields: { ...document.fields, ...fields } }).status,
    ).toBe("clean");
  });

  it("reports unreadable and foreign documents instead of changing them", () => {
    const document = createStoredDocument("CODE-1", 2);

    expect(
      redactActivityDocument({
        ...document,
        fields: { ...document.fields, payload: { stringValue: "{" } },
      }).status,
    ).toBe("unreadable");
    expect(
      redactActivityDocument({
        ...document,
        fields: { ...document.fields, app: { stringValue: "other-app" } },
      }).status,
    ).toBe("foreign");
  });

  function createFetch() {
    return vi.fn(async (url: string, options?: RequestInit) => {
      if (options?.method === "PATCH") {
        return new Response("{}", { status: 200 });
      }

      return new Response(
        JSON.stringify(
          url.includes("pageToken=next")
            ? { documents: [createStoredDocument("CODE-2", 1)] }
            : { documents: [createStoredDocument("CODE-1", 2)], nextPageToken: "next" },
        ),
        { status: 200 },
      );
    });
  }

  it("only counts documents unless applying is requested", async () => {
    const fetchImpl = createFetch();

    const summary = await redactPublicRosters({ projectId: "p", token: "t", apply: false, fetchImpl });

    expect(summary).toEqual({ total: 2, redact: 2, clean: 0, unreadable: 0, foreign: 0, failed: 0 });
    expect(fetchImpl.mock.calls.some(([, options]) => options?.method === "PATCH")).toBe(false);
  });

  it("updates only the roster fields and only if the document is unchanged since it was read", async () => {
    const fetchImpl = createFetch();

    await redactPublicRosters({ projectId: "p", token: "t", apply: true, fetchImpl });

    const writes = fetchImpl.mock.calls.filter(([, options]) => options?.method === "PATCH");
    expect(writes).toHaveLength(2);
    const query = new URL(writes[0]![0]).searchParams;
    expect(query.getAll("updateMask.fieldPaths")).toEqual(["schemaVersion", "payload"]);
    expect(query.get("currentDocument.updateTime")).toBe("2026-05-05T10:00:00.000000Z");
  });
});
