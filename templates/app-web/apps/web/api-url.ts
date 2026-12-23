export function getApiUrl(): string {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL;
  if (!apiUrl) {
    throw new Error('Falta NEXT_PUBLIC_API_URL. Usa los scripts dev, build y start de package.json.');
  }
  return apiUrl;
}
