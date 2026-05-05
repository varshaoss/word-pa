export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `Required env var ${name} is not set. Copy .env.example to .env and fill in your values.`
    );
  }
  return value;
}
