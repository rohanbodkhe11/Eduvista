import { createClient } from '@supabase/supabase-js';

export interface StorageUploadResult {
  uploaded: boolean;
  bucket: string | null;
  path: string | null;
  error?: string;
}

export const ALLOWED_MATERIAL_MIMES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;

export type AllowedMaterialMime = (typeof ALLOWED_MATERIAL_MIMES)[number];

function getStorageClient() {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !serviceKey || url.includes('your-project-ref')) {
    return null;
  }
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function sanitizeStorageFilename(filename: string, fallback: string): string {
  const base = filename.split(/[\\/]/).pop() || fallback;
  return (
    base
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80) || fallback
  );
}

/**
 * Server-only Supabase Storage uploader for study materials (PDF & images) and quiz source PDFs.
 * Uses SUPABASE_SERVICE_ROLE_KEY strictly on the server (never exposed to browser).
 * Gracefully degrades with uploaded: false if Storage keys are not configured yet.
 */
export async function uploadMaterialToSupabaseStorage(params: {
  contentHash: string;
  filename: string;
  buffer: Buffer;
  mimeType: AllowedMaterialMime;
  folder?: 'study-materials' | 'quiz-sources';
  bucket?: string;
}): Promise<StorageUploadResult> {
  const bucket = params.bucket || process.env.SUPABASE_QUIZ_BUCKET || 'eduvista-materials';
  const client = getStorageClient();

  if (!client) {
    return {
      uploaded: false,
      bucket: null,
      path: null,
      error: 'Supabase Storage server credentials are not configured.',
    };
  }

  const folder = params.folder || 'study-materials';
  const fallback = params.mimeType === 'application/pdf' ? 'study-material.pdf' : 'study-material.png';
  const safeName = sanitizeStorageFilename(params.filename, fallback);
  const storagePath = `${folder}/${params.contentHash.slice(0, 16)}_${safeName}`;

  try {
    const { data: buckets } = await client.storage.listBuckets();
    if (!buckets?.some((b) => b.name === bucket)) {
      await client.storage
        .createBucket(bucket, {
          public: false,
          fileSizeLimit: 15 * 1024 * 1024,
          allowedMimeTypes: [...ALLOWED_MATERIAL_MIMES],
        })
        .catch(() => {});
    }

    const { error } = await client.storage.from(bucket).upload(storagePath, params.buffer, {
      contentType: params.mimeType,
      upsert: true,
    });
    if (error) {
      return { uploaded: false, bucket: null, path: null, error: error.message };
    }
    return { uploaded: true, bucket, path: storagePath };
  } catch (err) {
    return {
      uploaded: false,
      bucket: null,
      path: null,
      error: err instanceof Error ? err.message : 'Storage upload failed',
    };
  }
}

export async function uploadPdfToSupabaseStorage(params: {
  contentHash: string;
  filename: string;
  buffer: Buffer;
  bucket?: string;
}): Promise<StorageUploadResult> {
  return uploadMaterialToSupabaseStorage({
    ...params,
    mimeType: 'application/pdf',
    folder: 'quiz-sources',
  });
}

export async function downloadFromSupabaseStorage(
  bucket: string,
  storagePath: string
): Promise<Buffer | null> {
  const client = getStorageClient();
  if (!client) return null;
  try {
    const { data, error } = await client.storage.from(bucket).download(storagePath);
    if (error || !data) return null;
    const arrayBuffer = await data.arrayBuffer();
    return Buffer.from(arrayBuffer);
  } catch {
    return null;
  }
}

export async function deleteFromSupabaseStorage(
  bucket: string,
  storagePath: string
): Promise<void> {
  const client = getStorageClient();
  if (!client) return;
  try {
    await client.storage.from(bucket).remove([storagePath]);
  } catch {
    // Non-fatal cleanup error
  }
}

export async function uploadPrivateReceiptPdf(params: {
  storagePath: string;
  buffer: Buffer;
  bucket?: string;
}): Promise<StorageUploadResult> {
  const bucket = params.bucket || process.env.SUPABASE_RECEIPTS_BUCKET || 'eduvista-receipts';
  const client = getStorageClient();
  if (!client) {
    return {
      uploaded: false,
      bucket: null,
      path: null,
      error: 'Supabase Storage server credentials are not configured.',
    };
  }
  try {
    const { data: buckets } = await client.storage.listBuckets();
    if (!buckets?.some((b) => b.name === bucket)) {
      await client.storage
        .createBucket(bucket, {
          public: false,
          fileSizeLimit: 10 * 1024 * 1024,
          allowedMimeTypes: ['application/pdf'],
        })
        .catch(() => {});
    }
    const { error } = await client.storage.from(bucket).upload(params.storagePath, params.buffer, {
      contentType: 'application/pdf',
      upsert: true,
    });
    if (error) {
      return { uploaded: false, bucket: null, path: null, error: error.message };
    }
    return { uploaded: true, bucket, path: params.storagePath };
  } catch (err) {
    return {
      uploaded: false,
      bucket: null,
      path: null,
      error: err instanceof Error ? err.message : 'Receipt storage upload failed',
    };
  }
}

export async function createPrivateSignedUrl(
  bucket: string,
  storagePath: string,
  expiresInSeconds = 300
): Promise<string | null> {
  const client = getStorageClient();
  if (!client) return null;
  try {
    const { data, error } = await client.storage.from(bucket).createSignedUrl(storagePath, expiresInSeconds, {
      download: true,
    });
    if (error || !data?.signedUrl) return null;
    return data.signedUrl;
  } catch {
    return null;
  }
}

