/**
 * Mock Level Up API.
 *
 * A small stand-in for the real graduates API, so the React app has something to talk to.
 * Graduates are stored in mock-api/data/graduates.json, which is created from graduates.seed.json
 * the first time the server starts. Delete that file (or run `npm run api:reset`) to start over.
 *
 * You don't need to change this file to complete the assessment.
 *
 *   npm run api        starts the API on http://localhost:5045
 *
 * Environment variables:
 *   MOCK_API_PORT      port to listen on (default 5045)
 *   MOCK_API_DELAY_MS  delay added to every response, to simulate a real network (default 400)
 */
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.MOCK_API_PORT ?? 5045);
const DELAY_MS = Number(process.env.MOCK_API_DELAY_MS ?? 400);

const here = dirname(fileURLToPath(import.meta.url));
const SEED_FILE = join(here, "graduates.seed.json");
const DATA_FILE = join(here, "data", "graduates.json");

// --- Storage ---------------------------------------------------------------------------------------

async function ensureDataFile() {
  if (!existsSync(DATA_FILE)) {
    await mkdir(dirname(DATA_FILE), { recursive: true });
    await copyFile(SEED_FILE, DATA_FILE);
  }
}

async function readGraduates() {
  return JSON.parse(await readFile(DATA_FILE, "utf8"));
}

// Writes are queued so that two requests at the same time can't overwrite each other's changes.
let writeQueue = Promise.resolve();
function updateGraduates(change) {
  const run = writeQueue.then(async () => {
    const graduates = await readGraduates();
    const result = change(graduates);
    await writeFile(DATA_FILE, JSON.stringify(graduates, null, 2) + "\n");
    return result;
  });
  writeQueue = run.catch(() => {});
  return run;
}

// --- Rules -----------------------------------------------------------------------------------------

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function today() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function parseDate(value) {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  // Reject dates that roll over, such as 2023-02-30.
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

function calculateAge(dateOfBirth) {
  const birth = parseDate(dateOfBirth);
  const now = today();
  let age = now.getFullYear() - birth.getFullYear();
  const birthdayThisYear = new Date(now.getFullYear(), birth.getMonth(), birth.getDate());
  if (birthdayThisYear > now) age -= 1;
  return age;
}

function timestamp() {
  // Local date and time without a time zone, for example "2026-12-03T09:15:42".
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
    `T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
  );
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

/** Returns { values } when the body is valid, or { errors } keyed by property name. */
function validate(body) {
  const errors = {};
  const values = {
    firstName: text(body?.firstName),
    lastName: text(body?.lastName),
    emailAddress: text(body?.emailAddress),
    phoneNumber: text(body?.phoneNumber),
    dateOfBirth: text(body?.dateOfBirth),
  };

  if (!values.firstName) errors.firstName = ["First name is required."];
  if (!values.lastName) errors.lastName = ["Last name is required."];
  if (values.emailAddress && !EMAIL_PATTERN.test(values.emailAddress)) {
    errors.emailAddress = ["Email address is not valid."];
  }

  const dateOfBirth = parseDate(values.dateOfBirth);
  if (!values.dateOfBirth) {
    errors.dateOfBirth = ["Date of birth is required."];
  } else if (!dateOfBirth) {
    errors.dateOfBirth = ["Date of birth must be a valid date in the format YYYY-MM-DD."];
  } else if (dateOfBirth >= today()) {
    errors.dateOfBirth = ["Date of birth must be before today."];
  }

  return Object.keys(errors).length ? { errors } : { values };
}

/** The shape the API returns, with the age worked out today. */
function toResponse(graduate) {
  return {
    graduateId: graduate.graduateId,
    firstName: graduate.firstName,
    lastName: graduate.lastName,
    emailAddress: graduate.emailAddress,
    phoneNumber: graduate.phoneNumber,
    dateOfBirth: graduate.dateOfBirth,
    age: calculateAge(graduate.dateOfBirth),
    dateCreated: graduate.dateCreated,
    dateEdited: graduate.dateEdited,
    isDeleted: graduate.isDeleted,
  };
}

// --- HTTP helpers ----------------------------------------------------------------------------------

function send(res, status, body, headers = {}) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  res.writeHead(status, {
    ...(body === undefined ? {} : { "Content-Type": "application/json; charset=utf-8" }),
    ...headers,
  });
  res.end(payload);
}

function problem(res, status, title, extra = {}) {
  send(res, status, { title, status, ...extra }, { "Content-Type": "application/problem+json; charset=utf-8" });
}

function validationProblem(res, errors) {
  problem(res, 400, "One or more validation errors occurred.", { errors });
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return undefined;
  return JSON.parse(raw);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- Routes ----------------------------------------------------------------------------------------

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const match = url.pathname.match(/^\/api\/graduates\/?([^/]*)$/);
  if (!match) return problem(res, 404, "Not Found", { detail: `No endpoint at ${url.pathname}.` });

  const id = decodeURIComponent(match[1]);
  const notFound = () => problem(res, 404, "Not Found", { detail: `No graduate with the ID '${id}'.` });

  // /api/graduates
  if (!id) {
    if (req.method === "GET") {
      const graduates = await readGraduates();
      return send(res, 200, graduates.filter((g) => !g.isDeleted).map(toResponse));
    }

    if (req.method === "POST") {
      const { values, errors } = validate(await readJson(req));
      if (errors) return validationProblem(res, errors);

      const graduate = {
        graduateId: randomUUID(),
        ...values,
        dateCreated: timestamp(),
        dateEdited: null,
        isDeleted: false,
      };
      await updateGraduates((graduates) => graduates.push(graduate));
      return send(res, 201, toResponse(graduate), { Location: `/api/graduates/${graduate.graduateId}` });
    }

    return problem(res, 405, "Method Not Allowed", { detail: "Use GET or POST on /api/graduates." });
  }

  // /api/graduates/{id}
  if (req.method === "GET") {
    const graduate = (await readGraduates()).find((g) => g.graduateId === id && !g.isDeleted);
    return graduate ? send(res, 200, toResponse(graduate)) : notFound();
  }

  if (req.method === "PUT") {
    const { values, errors } = validate(await readJson(req));
    if (errors) return validationProblem(res, errors);

    const updated = await updateGraduates((graduates) => {
      const graduate = graduates.find((g) => g.graduateId === id && !g.isDeleted);
      if (!graduate) return null;
      Object.assign(graduate, values, { dateEdited: timestamp() });
      return graduate;
    });
    return updated ? send(res, 200, toResponse(updated)) : notFound();
  }

  if (req.method === "DELETE") {
    const deleted = await updateGraduates((graduates) => {
      const graduate = graduates.find((g) => g.graduateId === id && !g.isDeleted);
      if (!graduate) return false;
      graduate.isDeleted = true;
      return true;
    });
    return deleted ? send(res, 204) : notFound();
  }

  return problem(res, 405, "Method Not Allowed", { detail: "Use GET, PUT or DELETE on /api/graduates/{id}." });
}

// --- Server ----------------------------------------------------------------------------------------

await ensureDataFile();

const server = createServer(async (req, res) => {
  // Allow the Vite dev server to call the API directly as well as through its proxy.
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept");
  if (req.method === "OPTIONS") return send(res, 204);

  await sleep(DELAY_MS);
  try {
    await handle(req, res);
  } catch (error) {
    if (error instanceof SyntaxError) {
      return problem(res, 400, "Bad Request", { detail: "The request body is not valid JSON." });
    }
    console.error(error);
    problem(res, 500, "Internal Server Error");
  } finally {
    console.log(`${req.method} ${req.url} -> ${res.statusCode}`);
  }
});

server.listen(PORT, () => {
  console.log(`Mock Level Up API running on http://localhost:${PORT}/api/graduates`);
  console.log(`Data file: ${DATA_FILE}`);
});
