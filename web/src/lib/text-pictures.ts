import { API_BASE } from './api';
import { uploadFile } from './files';

// Pictures and voice notes (voice-note.ts) to send by text. Twilio takes JPEG, PNG and GIF, ten and 5 MB in
// all in one text (api/src/sms/send.ts), so bigger pictures and other kinds
// (a phone's HEIC, WebP) are redrawn as a smaller JPEG first. That also drops
// the place a photo was taken from the ones it redraws.
// PDFs go along too, but the text carries a link to each instead of the file.

export interface TextPicture {
  key: string;
  kind: 'image' | 'audio' | 'pdf';
  // to show it
  url: string;
  file?: File;
  // a picture's size, known once it was shown in the message box
  width?: number;
  height?: number;
  // once it is uploaded; a text sent again does not upload it again
  fileId?: string;
}

export const MAX_PICTURES = 10;
export const MAX_PICTURE_BYTES = 4_900_000;
// ten of these fit in one text
export const MAX_PDF_BYTES = 25_000_000;
const EACH_BYTES = 480_000;
const MAX_EDGE = 1600;

const nameFor = (file: File, ext: string) => {
  const base = file.name.replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 16);
  return `${base || 'picture'}.${ext}`;
};

// Carriers squash a bigger GIF to a stamp; the server makes it fit with more
// care (api/src/image-convert.ts). When it cannot, the GIF goes as it is.
const GIF_BYTES = 590_000;
const GIF_MAX_UPLOAD = 20 * 1024 * 1024;
async function fitGif(file: File): Promise<Blob> {
  if (file.size <= GIF_BYTES) return file;
  if (file.size > GIF_MAX_UPLOAD) throw new Error(`${file.name || 'This GIF'} is too big: a GIF can be up to 20 MB.`);
  let why = 'This GIF could not be made smaller. Try a shorter one.';
  try {
    const res = await fetch(`${API_BASE}/v1/sms/gif`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/octet-stream' }, body: file });
    if (res.ok) return await res.blob();
    why = ((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? why;
  } catch {
    // no answer: as it is, below
  }
  if (file.size > MAX_PICTURE_BYTES) throw new Error(why);
  return file;
}

async function shrink(file: File): Promise<File> {
  if (file.type === 'image/gif') return new File([await fitGif(file)], nameFor(file, 'gif'), { type: 'image/gif' });
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(`${file.name || 'This file'} is not a picture this browser can read. Save it as a JPEG or PNG first.`);
  }
  try {
    const known = file.type === 'image/jpeg' || file.type === 'image/png';
    if (known && file.size <= EACH_BYTES) return new File([file], nameFor(file, file.type === 'image/png' ? 'png' : 'jpg'), { type: file.type });
    const canvas = document.createElement('canvas');
    let scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    let quality = 0.82;
    for (;;) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const g = canvas.getContext('2d');
      if (!g) throw new Error('This browser cannot prepare the picture.');
      // a JPEG has no see-through parts
      g.fillStyle = '#fff';
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', quality));
      if (!blob) throw new Error('This browser cannot prepare the picture.');
      if (blob.size <= EACH_BYTES || canvas.width < 200) return new File([blob], nameFor(file, 'jpg'), { type: 'image/jpeg' });
      if (quality > 0.6) quality -= 0.12;
      else scale *= 0.75;
    }
  } finally {
    bitmap.close();
  }
}

let keys = 0;
export const isPdf = (file: File) => file.type === 'application/pdf';
export async function preparePicture(file: File): Promise<TextPicture> {
  if (isPdf(file)) {
    if (file.size > MAX_PDF_BYTES) throw new Error(`${file.name || 'This PDF'} is too big: a PDF can be up to 25 MB.`);
    return { key: `pdf-${++keys}`, kind: 'pdf', file, url: URL.createObjectURL(file) };
  }
  const small = await shrink(file);
  return { key: `picture-${++keys}`, kind: 'image', file: small, url: URL.createObjectURL(small) };
}

export const voiceNote = (file: File): TextPicture => ({ key: `voice-${++keys}`, kind: 'audio', file, url: URL.createObjectURL(file) });

// what counts for the text's 5 MB: a PDF is only a link
export const sizeOf = (list: TextPicture[]) => list.reduce((n, p) => n + (p.kind === 'pdf' ? 0 : p.file?.size ?? 0), 0);

// Frees a picture that is no longer shown (only ones made here hold memory)
export function dropPicture(p: TextPicture): void {
  if (p.file) URL.revokeObjectURL(p.url);
}

// The CRM files of the pictures, uploading the ones that are not there yet
export async function uploadPictures(list: TextPicture[], contactId: string): Promise<string[]> {
  return Promise.all(list.map(async (p) => {
    p.fileId ??= await uploadFile(p.file!, { associate_with: { object: 'contacts', id: contactId } });
    return p.fileId;
  }));
}
