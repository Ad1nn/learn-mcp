// Turns text into embeddings: lists of numbers where a similar meaning gives similar numbers.
// The Worker and the scripts both use this file, so it imports nothing from either.
//
// The question and the passages MUST be embedded by the same model. Each model invents its own
// 1,024 directions, so comparing vectors from two models gives a number that means nothing, with
// no error to warn you. That is why an embedder carries its model's name: it is saved beside
// every vector, and a search looks only at vectors with that name.

export const DIMENSIONS = 1024;
export const REAL_MODEL = "@cf/baai/bge-m3";
// The most texts bge-m3 takes in one call.
export const MAX_TEXTS = 100;

export type Embedder = {
  model: string;
  // The lowest similarity that counts as an answer. Each model has its own scale, so each has its
  // own numbers, chosen with evals/retrieval.json (npm run eval:retrieval). Products need a higher
  // one: their short descriptions all look a little like any request for a thing to buy.
  threshold: { policies: number; products: number };
  embed(texts: string[]): Promise<number[][]>;
};

// Sends the texts to the real model and gives back whatever it answered.
export type CallModel = (texts: string[]) => Promise<unknown>;

export function realEmbedder(callModel: CallModel): Embedder {
  return {
    model: REAL_MODEL,
    threshold: { policies: 0.465, products: 0.535 },
    async embed(texts) {
      if (texts.length === 0 || texts.length > MAX_TEXTS) throw new Error(`embed() takes 1 to ${MAX_TEXTS} texts, not ${texts.length}.`);
      const answer = await callModel(texts);
      const data = typeof answer === "object" && answer !== null && "data" in answer ? answer.data : undefined;
      return checkVectors(data, texts.length);
    },
  };
}

// Fails loudly. A short or empty vector that got through would only show up as bad answers.
export function checkVectors(data: unknown, expected: number): number[][] {
  if (!Array.isArray(data) || data.length !== expected) throw new Error(`The embeddings model did not return ${expected} vector(s).`);
  for (const vector of data) {
    if (!Array.isArray(vector) || vector.length !== DIMENSIONS || !vector.every((n) => Number.isFinite(n))) {
      throw new Error(`An embedding must be ${DIMENSIONS} numbers. Is this the right model?`);
    }
  }
  return data as number[][];
}

// pgvector reads a vector as text, such as [0.1,0.2].
export const toVector = (embedding: number[]): string => `[${embedding.join(",")}]`;

// ------------------------------------------------------------------ the stand-in

// For tests and CI: the same text always gives the same vector, with no network. It is not a
// model. It knows only that the words on one line below mean the same, so it proves the wiring
// (cite, abstain, keep companies apart) and says nothing about how good the real search is.
const SAME_MEANING = [
  "discount off reduction cheaper markdown",
  "customer buyer client shop",
  "new first",
  "return refund back",
  "opened open used",
  "damaged broken spoiled",
  "pay payment paid invoice owe",
  "late overdue",
  "credit",
  "approval approve permission",
  "rice biryani",
  "tea chai",
  "sugar sweet sweetening",
  "lentil lentils dal",
  "oil frying",
  "spicy hot chilli chillies",
].map((line) => line.split(" "));
const IGNORED = new Set(
  ("a an and any are as at be before by can do does for from get gets give has have how i if in is it its may me much my no not of on one or " +
    "our per something than that the their them there they to up us we what when which who will with without you your").split(" "),
);

function standInVector(text: string): number[] {
  const vector = new Array<number>(DIMENSIONS).fill(0);
  // Never all zeros: the angle to a zero vector doesn't exist, and Postgres would answer NaN.
  vector[0] = 0.01;
  const words = text.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? [];
  for (const word of new Set(words)) {
    if (IGNORED.has(word)) continue;
    const stem = word.length > 3 ? word.replace(/s$/, "") : word;
    const group = SAME_MEANING.findIndex((same) => same.includes(word) || same.includes(stem));
    // Known words share their group's place. Any other word gets a place worked out from its letters.
    let place = group + 1;
    if (group === -1) {
      let hash = 7;
      for (const letter of stem) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
      place = SAME_MEANING.length + 1 + (hash % (DIMENSIONS - SAME_MEANING.length - 1));
    }
    vector[place] = group === -1 ? Math.max(vector[place]!, 0.5) : 1;
  }
  return vector;
}

export const testEmbedder: Embedder = {
  model: "test-stand-in-v1",
  threshold: { policies: 0.3, products: 0.3 },
  embed: async (texts) => texts.map(standInVector),
};

// kind comes from the EMBEDDINGS setting. An unknown one stops everything, because quietly using
// the stand-in on the live server would give bad answers that look fine.
export function pickEmbedder(kind: string | undefined, callModel: CallModel): Embedder {
  if (kind === "workers-ai") return realEmbedder(callModel);
  if (kind === "test") return testEmbedder;
  throw new Error(`EMBEDDINGS must be "workers-ai" or "test", not "${kind}".`);
}
