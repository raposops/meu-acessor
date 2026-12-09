import { google } from 'googleapis';
import { getAuthenticatedGoogleClient } from './auth.js';
import {
  downloadDriveFileBuffer,
  findOrCreateDriveFolder,
  moveDriveFileToFolder,
} from './drive.js';

export interface GoogleDocInfo {
  documentId: string;
  title: string;
  webViewLink: string;
  folderName?: string;
}

export async function createGoogleDoc(params: {
  title: string;
  content: string;
  folderId?: string;
  folderName?: string;
}): Promise<GoogleDocInfo> {
  const auth = await getAuthenticatedGoogleClient();
  const docs = google.docs({ version: 'v1', auth });

  const created = await docs.documents.create({
    requestBody: {
      title: params.title,
    },
  });

  const documentId = created.data.documentId;
  if (!documentId) {
    throw new Error('Google Docs não retornou documentId ao criar o documento.');
  }

  if (params.content.trim().length > 0) {
    await docs.documents.batchUpdate({
      documentId,
      requestBody: {
        requests: [
          {
            insertText: {
              location: { index: 1 },
              text: params.content,
            },
          },
        ],
      },
    });
  }

  let resolvedFolderName: string | undefined;
  if (params.folderId || params.folderName) {
    let targetFolderId = params.folderId;
    if (!targetFolderId && params.folderName) {
      const folder = await findOrCreateDriveFolder({ name: params.folderName });
      targetFolderId = folder.id;
      resolvedFolderName = folder.name;
    }
    if (targetFolderId) {
      await moveDriveFileToFolder({ fileId: documentId, targetFolderId });
    }
  }

  return {
    documentId,
    title: created.data.title ?? params.title,
    webViewLink: `https://docs.google.com/document/d/${documentId}/edit`,
    folderName: resolvedFolderName,
  };
}

export async function readGoogleDoc(documentId: string): Promise<{
  documentId: string;
  title: string;
  content: string;
  webViewLink: string;
}> {
  const auth = await getAuthenticatedGoogleClient();
  const docs = google.docs({ version: 'v1', auth });

  const response = await docs.documents.get({ documentId });
  const bodyContent = response.data.body?.content ?? [];
  const chunks: string[] = [];

  for (const structural of bodyContent) {
    const elements = structural.paragraph?.elements ?? [];
    for (const el of elements) {
      if (el.textRun?.content) {
        chunks.push(el.textRun.content);
      }
    }
  }

  return {
    documentId,
    title: response.data.title ?? '(Sem título)',
    content: chunks.join('').trim(),
    webViewLink: `https://docs.google.com/document/d/${documentId}/edit`,
  };
}

export async function appendToGoogleDoc(params: {
  documentId: string;
  text: string;
}): Promise<{ documentId: string; webViewLink: string }> {
  const auth = await getAuthenticatedGoogleClient();
  const docs = google.docs({ version: 'v1', auth });

  const current = await docs.documents.get({ documentId: params.documentId });
  const content = current.data.body?.content ?? [];
  const lastElement = content[content.length - 1];
  const endIndex = Math.max((lastElement?.endIndex ?? 2) - 1, 1);

  await docs.documents.batchUpdate({
    documentId: params.documentId,
    requestBody: {
      requests: [
        {
          insertText: {
            location: { index: endIndex },
            text: `\n${params.text}`,
          },
        },
      ],
    },
  });

  return {
    documentId: params.documentId,
    webViewLink: `https://docs.google.com/document/d/${params.documentId}/edit`,
  };
}

export async function exportGoogleDocAsPdf(documentId: string): Promise<{
  buffer: Buffer;
  filename: string;
  mimeType: string;
}> {
  return downloadDriveFileBuffer(documentId);
}
