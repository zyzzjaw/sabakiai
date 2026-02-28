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

function normalizeChallengeText(input: string): string {
  return input
    .replace(/[^a-zA-Z0-9+\-*/. ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function wordToNumber(word: string): number | null {
  const map: Record<string, number> = {
    zero: 0,
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    eleven: 11,
    twelve: 12,
    thirteen: 13,
    fourteen: 14,
    fifteen: 15,
    sixteen: 16,
    seventeen: 17,
    eighteen: 18,
    nineteen: 19,
    twenty: 20,
    thirty: 30,
    forty: 40,
    fifty: 50,
    sixty: 60,
    seventy: 70,
    eighty: 80,
    ninety: 90,
    hundred: 100,
  };
  return map[word] ?? null;
}

function parseNumberTokens(tokens: string[]): number[] {
  const values: number[] = [];
  for (const token of tokens) {
    const numeric = Number(token);
    if (!Number.isNaN(numeric)) {
      values.push(numeric);
      continue;
    }
    const maybeWord = wordToNumber(token);
    if (maybeWord !== null) values.push(maybeWord);
  }
  return values;
}

function solveChallenge(challengeText: string): string {
  const normalized = normalizeChallengeText(challengeText);
  const tokens = normalized.split(" ");
  const nums = parseNumberTokens(tokens);

  const opToken = tokens.find((t) => ["+", "-", "*", "/", "plus", "add", "minus", "subtract", "times", "multiply", "divided", "divide", "slows", "slowed"].includes(t));
  const a = nums[0];
  const b = nums[1];
  if (a === undefined || b === undefined) {
    throw new Error(`Could not parse challenge numbers: "${challengeText}"`);
  }

  let value: number;
  if (!opToken || opToken === "+" || opToken === "plus" || opToken === "add") {
    value = a + b;
  } else if (opToken === "-" || opToken === "minus" || opToken === "subtract" || opToken === "slows" || opToken === "slowed") {
    value = a - b;
  } else if (opToken === "*" || opToken === "times" || opToken === "multiply") {
    value = a * b;
  } else {
    value = a / b;
  }
  return value.toFixed(2);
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
  const answer = solveChallenge(candidate.challenge_text);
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
