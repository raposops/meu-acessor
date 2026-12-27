import { Readable } from 'node:stream';
import { google } from 'googleapis';
import { getAuthenticatedGoogleClient } from './auth.js';

export interface DriveFileInfo {
  id: string;
  name: string;
  mimeType: string;
  webViewLink: string | null;
  modifiedTime: string | null;
  parents: string[];
}

export async function searchDriveFiles(params: {
  query?: string;
  mimeType?: string;
  folderId?: string;
  maxResults?: number;
}): Promise<DriveFileInfo[]> {
  const auth = await getAuthenticatedGoogleClient();
  const drive = google.drive({ version: 'v3', auth });

  const clauses: string[] = ['trashed = false'];
  if (params.query?.trim()) {
    const escaped = params.query.trim().replace(/'/g, "\\'");
    clauses.push(`(name contains '${escaped}' or fullText contains '${escaped}')`);
  }
  if (params.mimeType?.trim()) {
    const escapedMime = params.mimeType.trim().replace(/'/g, "\\'");
    clauses.push(`mimeType = '${escapedMime}'`);
  }
  if (params.folderId?.trim()) {
    const escapedFolder = params.folderId.trim().replace(/'/g, "\\'");
    clauses.push(`'${escapedFolder}' in parents`);
  }

  const response = await drive.files.list({
    q: clauses.join(' and '),
    pageSize: Math.min(params.maxResults ?? 15, 50),
    fields: 'files(id, name, mimeType, webViewLink, modifiedTime, parents)',
    orderBy: 'modifiedTime desc',
  });

  return (response.data.files ?? []).map((f) => ({
    id: f.id ?? '',
    name: f.name ?? '(sem nome)',
    mimeType: f.mimeType ?? '',
    webViewLink: f.webViewLink ?? null,
    modifiedTime: f.modifiedTime ?? null,
    parents: f.parents ?? [],
  }));
}

export async function getDriveFileMetadata(fileId: string): Promise<DriveFileInfo> {
  const auth = await getAuthenticatedGoogleClient();
  const drive = google.drive({ version: 'v3', auth });

  const response = await drive.files.get({
    fileId,
    fields: 'id, name, mimeType, webViewLink, modifiedTime, parents',
  });

  const f = response.data;
  return {
    id: f.id ?? fileId,
    name: f.name ?? '(sem nome)',
    mimeType: f.mimeType ?? '',
    webViewLink: f.webViewLink ?? null,
    modifiedTime: f.modifiedTime ?? null,
    parents: f.parents ?? [],
  };
}

const DRIVE_FOLDER_CACHE_TTL_MS = 10 * 60 * 1000;
const driveFolderCache = new Map<string, { info: DriveFileInfo; cachedAt: number }>();

export async function findOrCreateDriveFolder(params: {
  name: string;
  parentFolderId?: string;
}): Promise<DriveFileInfo> {
  const cacheKey = `${params.parentFolderId ?? 'root'}::${params.name.trim().toLowerCase()}`;
  const cached = driveFolderCache.get(cacheKey);
  if (cached && Date.now() - cached.cachedAt < DRIVE_FOLDER_CACHE_TTL_MS) {
    return cached.info;
  }

  const auth = await getAuthenticatedGoogleClient();
  const drive = google.drive({ version: 'v3', auth });

  const escapedName = params.name.trim().replace(/'/g, "\\'");
  const clauses = [
    'trashed = false',
    "mimeType = 'application/vnd.google-apps.folder'",
    `name = '${escapedName}'`,
  ];
  if (params.parentFolderId) {
    clauses.push(`'${params.parentFolderId.replace(/'/g, "\\'")}' in parents`);
  }

  const existing = await drive.files.list({
    q: clauses.join(' and '),
    pageSize: 1,
    fields: 'files(id, name, mimeType, webViewLink, modifiedTime, parents)',
  });

  const found = existing.data.files?.[0];
  if (found?.id) {
    const info: DriveFileInfo = {
      id: found.id,
      name: found.name ?? params.name,
      mimeType: found.mimeType ?? 'application/vnd.google-apps.folder',
      webViewLink: found.webViewLink ?? null,
      modifiedTime: found.modifiedTime ?? null,
      parents: found.parents ?? [],
    };
    driveFolderCache.set(cacheKey, { info, cachedAt: Date.now() });
    return info;
  }

  const created = await drive.files.create({
    requestBody: {
      name: params.name.trim(),
      mimeType: 'application/vnd.google-apps.folder',
      parents: params.parentFolderId ? [params.parentFolderId] : undefined,
    },
    fields: 'id, name, mimeType, webViewLink, modifiedTime, parents',
  });

  const f = created.data;
  const info: DriveFileInfo = {
    id: f.id ?? '',
    name: f.name ?? params.name,
    mimeType: f.mimeType ?? 'application/vnd.google-apps.folder',
    webViewLink: f.webViewLink ?? null,
    modifiedTime: f.modifiedTime ?? null,
    parents: f.parents ?? [],
  };
  driveFolderCache.set(cacheKey, { info, cachedAt: Date.now() });
  return info;
}

export async function createDriveTextFile(params: {
  name: string;
  content: string;
  mimeType?: string;
  folderId?: string;
  folderName?: string;
}): Promise<DriveFileInfo> {
  const auth = await getAuthenticatedGoogleClient();
  const drive = google.drive({ version: 'v3', auth });

  let targetFolderId = params.folderId;
  if (!targetFolderId && params.folderName?.trim()) {
    const folder = await findOrCreateDriveFolder({ name: params.folderName.trim() });
    targetFolderId = folder.id;
  }

  const mimeType = params.mimeType || 'text/plain';
  const created = await drive.files.create({
    requestBody: {
      name: params.name,
      mimeType,
      parents: targetFolderId ? [targetFolderId] : undefined,
    },
    media: {
      mimeType,
      body: Readable.from([Buffer.from(params.content, 'utf8')]),
    },
    fields: 'id, name, mimeType, webViewLink, modifiedTime, parents',
  });

  const f = created.data;
  return {
    id: f.id ?? '',
    name: f.name ?? params.name,
    mimeType: f.mimeType ?? mimeType,
    webViewLink: f.webViewLink ?? null,
    modifiedTime: f.modifiedTime ?? null,
    parents: f.parents ?? [],
  };
}

export async function moveDriveFileToFolder(params: {
  fileId: string;
  targetFolderId?: string;
  targetFolderName?: string;
}): Promise<DriveFileInfo> {
  const auth = await getAuthenticatedGoogleClient();
  const drive = google.drive({ version: 'v3', auth });

  let folderId = params.targetFolderId;
  if (!folderId && params.targetFolderName?.trim()) {
    const folder = await findOrCreateDriveFolder({ name: params.targetFolderName.trim() });
    folderId = folder.id;
  }
  if (!folderId) {
    throw new Error('Informe targetFolderId ou targetFolderName para mover o arquivo.');
  }

  const current = await drive.files.get({
    fileId: params.fileId,
    fields: 'parents',
  });
  const previousParents = (current.data.parents ?? []).join(',');

  const updated = await drive.files.update({
    fileId: params.fileId,
    addParents: folderId,
    removeParents: previousParents || undefined,
    fields: 'id, name, mimeType, webViewLink, modifiedTime, parents',
  });

  const f = updated.data;
  return {
    id: f.id ?? params.fileId,
    name: f.name ?? '(sem nome)',
    mimeType: f.mimeType ?? '',
    webViewLink: f.webViewLink ?? null,
    modifiedTime: f.modifiedTime ?? null,
    parents: f.parents ?? [],
  };
}

export async function deleteDriveFile(params: {
  fileId: string;
  permanent?: boolean;
}): Promise<{ fileId: string; permanent: boolean }> {
  const auth = await getAuthenticatedGoogleClient();
  const drive = google.drive({ version: 'v3', auth });

  if (params.permanent) {
    await drive.files.delete({ fileId: params.fileId });
  } else {
    await drive.files.update({
      fileId: params.fileId,
      requestBody: { trashed: true },
    });
  }

  // Limpa cache caso o arquivo apagado seja uma pasta
  for (const [key, entry] of driveFolderCache.entries()) {
    if (entry.info.id === params.fileId) {
      driveFolderCache.delete(key);
    }
  }

  return { fileId: params.fileId, permanent: Boolean(params.permanent) };
}

/**
 * Baixa o conteúdo de um arquivo do Google Drive (exportando Google Docs/Sheets/Slides para PDF).
 */
export async function downloadDriveFileBuffer(fileId: string): Promise<{
  buffer: Buffer;
  filename: string;
  mimeType: string;
}> {
  const auth = await getAuthenticatedGoogleClient();
  const drive = google.drive({ version: 'v3', auth });
  const meta = await getDriveFileMetadata(fileId);

  const isGoogleNativeDoc = meta.mimeType.startsWith('application/vnd.google-apps.');

  if (isGoogleNativeDoc) {
    const exported = await drive.files.export(
      { fileId, mimeType: 'application/pdf' },
      { responseType: 'arraybuffer' }
    );
    const buffer = Buffer.from(exported.data as ArrayBuffer);
    const safeName = meta.name.endsWith('.pdf') ? meta.name : `${meta.name}.pdf`;
    return {
      buffer,
      filename: safeName,
      mimeType: 'application/pdf',
    };
  }

  const downloaded = await drive.files.get(
    { fileId, alt: 'media' },
    { responseType: 'arraybuffer' }
  );

  return {
    buffer: Buffer.from(downloaded.data as ArrayBuffer),
    filename: meta.name,
    mimeType: meta.mimeType || 'application/octet-stream',
  };
}
