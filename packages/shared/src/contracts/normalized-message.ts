export interface NormalizedMessage {
  source: "gmail";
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
  metadata: {
    labelIds: string[];
    snippetLength: number;
  };
}
