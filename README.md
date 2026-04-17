# word-pa

Word Personal Agent - AI upskilling project

## Prerequisites

- [Bun](https://bun.sh) runtime (install: `npm install -g bun`)
- An Azure OpenAI resource with a deployed model

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Create your environment file:

   ```bash
   cp .env.example .env
   ```

3. Edit `.env` with your Azure OpenAI credentials:
   - `AZURE_OPENAI_API_KEY` — your API key
   - `AZURE_OPENAI_ENDPOINT` — your resource endpoint
   - `AZURE_OPENAI_DEPLOYMENT` — your model deployment name
   - `OPENAI_API_VERSION` — API version (default in template works)

## Run

```bash
npm start
```

Or directly:

```bash
bun run src/index.ts
```
