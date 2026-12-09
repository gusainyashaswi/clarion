interface MessageFields {
  connectedAccountId: string;
  externalId: string;
  conversationId: string;
  sender: string;
  recipients: string[];
  subject: string | null;
  content: string;
  timestamp: Date;
  attachments: {
    filename: string;
    mimeType: string;
    sizeBytes: number | null;
    attachmentId: string | null;
  }[];
}

export type NormalizedMessage = MessageFields & (
  | { source: "gmail"; metadata: { labelIds: string[]; snippetLength: number } }
  | { source: "google_chat"; metadata: { spaceSelectionId: string; unresolvedSender: boolean } }
);
