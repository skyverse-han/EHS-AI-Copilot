export const OCR_CHANNELS = {
  recognizePage: 'ocr:recognize-page',
  cancelPage: 'ocr:cancel-page',
} as const;

export interface OcrPageInput {
  id: string;
  image: Uint8Array;
}

export const OCR_MAX_IMAGE_BYTES = 20 * 1024 * 1024;
