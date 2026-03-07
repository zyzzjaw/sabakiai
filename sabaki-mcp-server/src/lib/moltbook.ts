import { getEnv } from "./config.js";

type VerificationChallenge = {
  verification_code: string;
  challenge_text: string;
};

type ApiResponse = {
  success?: boolean;
  post?: { id: string; verification?: VerificationChallenge };
  comment?: { id: string; verification?: VerificationChallenge };
  submolt?: { id?: string; name?: string; verification?: VerificationChallenge };
  [key: string]: unknown;
};

function authHeaders(apiKey: string) {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };
}

/** Use LLM to solve the Moltbook challenge. */
async function solveChallengeWithLLM(challengeText: string): Promise<string> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY not set - cannot solve Moltbook challenge");
  }

  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "x-ai/grok-4.1-fast",
      messages: [
        {
          role: "system",
          content: `You are solving anti-bot verification challenges. The challenge text is obfuscated with random caps, special characters, and misspellings.

Your task:
1. Decode the obfuscated text to understand the math problem
2. Solve it and return ONLY the numeric answer with 2 decimal places
3. Common patterns: "tW/eNtY tHrEe" = "twenty three" = 23, "sE vEn" = "seven" = 7
4. Look for keywords like "total", "force", "add", "plus", "and" (addition), or "minus", "subtract" (subtraction)

Return ONLY the number (e.g., "30.00"), nothing else.`,
        },
        {
          role: "user",
          content: `Solve this challenge and return only the numeric answer:\n\n${challengeText}`,
        },
      ],
      temperature: 0,
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`OpenRouter error ${response.status}: ${errText.slice(0, 200)}`);
  }

  const result = (await response.json()) as {
    choices: Array<{ message: { content: string } }>;
  };
  const answer = result.choices[0]?.message?.content?.trim() || "";
  
  // Extract just the number
  const numMatch = answer.match(/[\d.]+/);
  if (!numMatch) {
    throw new Error(`LLM did not return a number: "${answer}"`);
  }
  
  const num = parseFloat(numMatch[0]);
  return num.toFixed(2);
}

async function verifyIfNeeded(apiKey: string, responseBody: ApiResponse) {
  const candidate =
    responseBody.post?.verification ||
    responseBody.comment?.verification ||
    responseBody.submolt?.verification;
  if (!candidate?.verification_code || !candidate.challenge_text) {
    return null;
  }

  const env = getEnv();
  const answer = await solveChallengeWithLLM(candidate.challenge_text);
  const verifyResp = await fetch(`${env.MOLTBOOK_BASE_URL}/verify`, {
    method: "POST",
    headers: authHeaders(apiKey),
    body: JSON.stringify({
      verification_code: candidate.verification_code,
      answer,
    }),
  });
  const verifyJson = (await verifyResp.json()) as ApiResponse;
  return { answer, verifyStatus: verifyResp.status, verifyResponse: verifyJson };
}

export async function createSubmolt(params: {
  apiKey: string;
  name: string;
  displayName: string;
  description?: string;
  allowCrypto?: boolean;
}) {
  const env = getEnv();
  const resp = await fetch(`${env.MOLTBOOK_BASE_URL}/submolts`, {
    method: "POST",
    headers: authHeaders(params.apiKey),
    body: JSON.stringify({
      name: params.name,
      display_name: params.displayName,
      description: params.description ?? "",
      allow_crypto: params.allowCrypto ?? true,
    }),
  });
  const body = (await resp.json()) as ApiResponse;
  const verification = await verifyIfNeeded(params.apiKey, body);
  return { status: resp.status, body, verification };
}

export async function createPost(params: {
  apiKey: string;
  submoltName: string;
  title: string;
  content: string;
}) {
  const env = getEnv();
  const resp = await fetch(`${env.MOLTBOOK_BASE_URL}/posts`, {
    method: "POST",
    headers: authHeaders(params.apiKey),
    body: JSON.stringify({
      submolt_name: params.submoltName,
      title: params.title,
      content: params.content,
    }),
  });
  const body = (await resp.json()) as ApiResponse;
  const verification = await verifyIfNeeded(params.apiKey, body);
  return { status: resp.status, body, verification };
}

export async function createComment(params: {
  apiKey: string;
  postId: string;
  content: string;
}) {
  const env = getEnv();
  const resp = await fetch(`${env.MOLTBOOK_BASE_URL}/posts/${params.postId}/comments`, {
    method: "POST",
    headers: authHeaders(params.apiKey),
    body: JSON.stringify({ content: params.content }),
  });
  const body = (await resp.json()) as ApiResponse;
  const verification = await verifyIfNeeded(params.apiKey, body);
  return { status: resp.status, body, verification };
}

export async function getPost(postId: string, apiKey: string) {
  const env = getEnv();
  const resp = await fetch(`${env.MOLTBOOK_BASE_URL}/posts/${postId}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  return { status: resp.status, body: (await resp.json()) as ApiResponse };
}

export interface MoltbookPost {
  id: string;
  title: string;
  content: string;
  created_at: string;
  submolt_name: string;
  comments?: Array<{ id: string; content: string; created_at: string }>;
}

export async function listSubmoltPosts(submoltName: string, apiKey: string, limit = 50): Promise<MoltbookPost[]> {
  const env = getEnv();
  const resp = await fetch(`${env.MOLTBOOK_BASE_URL}/posts?submolt=${encodeURIComponent(submoltName)}&limit=${limit}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  
  if (!resp.ok) {
    return [];
  }
  
  const body = await resp.json() as { posts?: MoltbookPost[] };
  return body.posts || [];
}
