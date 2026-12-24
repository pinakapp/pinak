// Dateigröße passt weiterhin in attachments.size (PostgreSQL integer); 0 schaltet diese Grenzen nicht aus.
export function readUploadLimits(env: Record<string, string | undefined>, invalid: (message: string) => never = message => { throw new Error(message); }) {
  const file = env.UPLOAD_MAX_FILE_MB?.trim() || '25', count = env.UPLOAD_MAX_PER_CARD?.trim() || '100';
  const maxFileBytes = Math.floor(Number(file) * 1024 ** 2), maxPerCard = Number(count);
  if (!Number.isFinite(Number(file)) || maxFileBytes < 1 || maxFileBytes > 2147483647) invalid('UPLOAD_MAX_FILE_MB muss eine positive Zahl sein (mindestens 1 Byte, höchstens 2147483647 Byte; MB mit Dezimalpunkt)');
  if (!Number.isSafeInteger(maxPerCard) || maxPerCard < 1) invalid('UPLOAD_MAX_PER_CARD muss eine positive ganze Zahl sein');
  return { maxFileBytes, maxPerCard };
}
