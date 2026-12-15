// The words drilled after a round: still-wrong ones first, then by how often missed.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const src = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
const body = src.slice(src.indexOf("const TAIL_FRESH"), src.indexOf("async function startTailDrill"));
const { noteMissedWords, roundWords } = new Function(body + "; return { noteMissedWords, roundWords };")();

const s = {};
noteMissedWords(s, { id: "a" }, ["latency", "throughput"]);
noteMissedWords(s, { id: "a" }, ["throughput"]);          // second try at "a": latency fixed
noteMissedWords(s, { id: "b" }, ["drift", "latency"]);
noteMissedWords(s, { id: "c" }, ["metric"]);
noteMissedWords(s, { id: "c" }, []);                      // "c" passed in the end
// still wrong at the end: latency and throughput (2 misses each; a tie keeps the order first missed),
// drift (1); then metric, fixed by the end
assert.deepStrictEqual(roundWords(s), ["latency", "throughput", "drift", "metric"]);
assert.deepStrictEqual(roundWords({}), []);

const many = {};
for (let i = 0; i < 12; i++) noteMissedWords(many, { id: "x" + i }, ["w" + i]);
assert.strictEqual(roundWords(many).length, 8, "at most 8 of the round's own words");
console.log("ok   tail drill words");
