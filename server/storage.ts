import { createClient } from '@supabase/supabase-js';

export interface StorageUploadResult {
  uploaded: boolean;
  bucket: string | null;
  path: string | null;
  error?: string;
}

/**
 * Server-only Supabase Storage uploader for quiz source PDFs.
 * Uses SUPABASE_SERVICE_ROLE_KEY strictly on the server (never exposed to browser).
 * Gracefully degrades with uploaded: false if Storage keys are not configured yet.
 */
export async function uploadPdfToSupabaseStorage(params: {
  contentHash: string;
  filename: string;
  buffer: Buffer;
  bucket?: string;
}): Promise<StorageUploadResult> {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const bucket = params.bucket || process.env.SUPABASE_QUIZ_BUCKET || 'eduvista-materials';

  if (!url || !serviceKey || url.includes('your-project-ref')) {
    return {
      uploaded: false,
      bucket: null,
      path: null,
      error: 'Supabase Storage server credentials are not configured; extracted text is cached in PostgreSQL.',
    };
  }

  const safeName = params.filename
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80) || 'study-material.pdf';
  const storagePath = `quiz-sources/${params.contentHash.slice(0, 16)}_${safeName}`;

  try {
    const client = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Ensure bucket exists (private by default)
    const { data: buckets } = await client.storage.listBuckets();
    if (!buckets?.some((b) => b.name === bucket)) {
      await client.storage.createBucket(bucket, {
        public: false,
        fileSizeLimit: 15 * 1024 * 1024,
        allowedMimeTypes: ['application/pdf'],
      }).catch(() => {});
    }

    const { error } = await client.storage.from(bucket).upload(storagePath, params.buffer, {
      contentType: 'application/pdf',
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
