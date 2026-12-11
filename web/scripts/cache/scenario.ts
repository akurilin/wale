// A short travel essay with unique edit targets. The final question
// checks whether the model uses the latest revision.
const paragraphs = [
  "We arrived at the little station well before sunrise. A line of yellow bulbs hung above the platform, and a porter was sweeping last night's leaves across the tiles.",
  "At the ticket window a woman in a green sweater unfolded a paper map. She traced the old coastal route with her finger, stopping where the track disappeared behind a fold.",
  "Our carriage was practically empty. I put my bag on the rack and watched two children chalk an elaborate hopscotch grid on the pavement outside.",
  "The train finally departed at seven. For the first mile we passed the backs of houses, then allotments, then an enormous field of cabbages still shining with dew.",
  "In the dining car, a man was making coffee in a dented copper pot. Every time the train leaned into a bend he lifted the pot a few inches from the stove.",
  "We came out of the tunnel beside a very wide river. Fishing boats lay on their sides on the exposed mud, their ropes stretched out towards the water.",
  "An hour later the conductor announced the name of a town I had only ever seen on postcards. Nobody got off. A small dog got on, followed by its owner.",
  "By lunchtime the sky had turned a dull grey. The glass in the window was cold against my forehead, and I could just make out a lighthouse at the end of the bay.",
  "We left the train at the end of the line and walked along a narrow road towards the harbour. The tide was coming in, lifting the boats one by one.",
  "On the wall of the cafe was a photograph of the same harbour a century earlier. The boats were different but the stone steps running down into the water were just the same.",
  "I bought a return ticket for the following morning. Back at the hotel the clerk gave me a brass key and pointed to a staircase just beyond the kitchen.",
  "That evening I sat by the open window and listened to the gulls. When the last train pulled out I could hear it all the way up the valley.",
];

export const essay = paragraphs.map((text, i) => ({
  id: `station-${i + 1}`,
  type: "p",
  children: [{ text }],
}));

const edits = [
  ["little station", "village station"],
  ["practically empty", "nearly empty"],
  ["finally departed", "pulled away"],
  ["very wide river", "broad river"],
  ["a dull grey", "slate grey"],
  ["brass key", "copper key"],
];

export const turns = edits.map(
  ([target, replacement]) =>
    `Replace “${target}” with “${replacement}” in the draft. Change nothing else. Confirm briefly.`,
);
export const answer = "copper key";
turns.push(
  "What kind of key does the clerk give me in the edited draft? Reply with the two words only.",
);

export function expectedText(turn: number) {
  return edits
    .slice(0, turn)
    .reduce(
      (text, [target, replacement]) => text.replace(target, replacement),
      paragraphs.join("\n"),
    );
}

// Feed scripted decisions through the real streaming SDK and database tools.
// In replay mode provider completions are billed but cannot change the next step.
export function scriptedResponse(
  turn: number,
  step: number,
  revision: string,
  documentId: string,
) {
  const edit = edits[turn - 1];
  const name = !edit ? null : ["read_document", "edit_document"][step];
  const input =
    name === "edit_document"
      ? {
          documentId,
          baseRevision: revision,
          operations: [
            {
              type: "replace_substring",
              blockId: essay[paragraphs.findIndex((text) => text.includes(edit[0]))].id,
              target: edit[0],
              replacement: edit[1],
            },
          ],
        }
      : { documentId };
  const delta = name
    ? {
        tool_calls: [
          {
            index: 0,
            id: `call_${turn}_${step}`,
            type: "function",
            function: { name, arguments: JSON.stringify(input) },
          },
        ],
      }
    : { content: edit ? "Done." : answer };
  const chunks = [
    { delta: { role: "assistant", ...delta }, finish_reason: null },
    { delta: {}, finish_reason: name ? "tool_calls" : "stop" },
  ].map((choice) => `data: ${JSON.stringify({ choices: [{ index: 0, ...choice }] })}\n\n`);
  return new Response(chunks.join("") + "data: [DONE]\n\n", {
    headers: { "Content-Type": "text/event-stream" },
  });
}
