type FirestoreFields = Record<string, { stringValue?: string; integerValue?: string }>;

export type RedactionStatus = "redact" | "clean" | "unreadable" | "foreign";

export function redactActivityDocument(document: { fields?: FirestoreFields }): {
  status: RedactionStatus;
  fields?: { schemaVersion: { integerValue: string }; payload: { stringValue: string } };
};

export function redactPublicRosters(params: {
  projectId: string;
  token: string;
  apply: boolean;
  collection?: string;
  fetchImpl?: (url: string, options?: RequestInit) => Promise<Response>;
}): Promise<Record<RedactionStatus | "total" | "failed", number>>;
