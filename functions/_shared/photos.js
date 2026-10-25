export const PHOTO_FILENAME = /^[a-f0-9-]+\.(?:jpg|png|webp|gif)$/i;

export async function deletePhoto(bucket, photo) {
  const match = /^\/uploads\/([a-f\d-]+\.(?:jpg|png|webp|gif))$/i.exec(photo || '');
  if (match) await bucket.delete(match[1]);
}
