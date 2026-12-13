import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { CommentBody, Vid, type Anchor, type BoardId } from "@virta/schema";
import { people } from "./workspace";
import type { buildAltoLife } from "./alto-life";
import type { ApiTokensService } from "../api-tokens/api-tokens.service";
import type { CommentsService } from "../comments/comments.service";
import type { MembersService } from "../workspaces/members.service";

export async function expandTeam(members: MembersService, workspace: string, admin: string) {
  const invite = async (email: string, role: "viewer" | "editor") =>
    (await members.add(workspace, admin, { email, role })).userId;
  return {
    lea: await invite(people.lea, "editor"),
    nico: await invite(people.nico, "editor"),
    ines: await invite(people.ines, "viewer"),
  };
}

type Life = Awaited<ReturnType<typeof buildAltoLife>>;
type Thread = { anchor: Anchor; question: string; reply: string; followUp?: string };
export function reviewNotes(life: Life, website: BoardId, workshop: BoardId) {
  const threads: Thread[] = [];
  function pin(
    boardId: BoardId,
    x: number,
    y: number,
    question: string,
    reply: string,
    followUp?: string,
  ) {
    threads.push({
      anchor: { kind: "board", boardId, x, y },
      question,
      reply,
      ...(followUp && { followUp }),
    });
  }
  const headings = [
    [
      "Could we also show the descent for Fanes?",
      "I’ll check the return leg with the guide before we print.",
    ],
    [
      "Is the elevation here for the hut itself?",
      "Yes, 2,060 m is the elevation of Rifugio Fanes.",
    ],
    [
      "Can Lea lead a second wildflower walk in July?",
      "She’ll know once the Sennes rota is final.",
    ],
    ["Does €145 cover a single guest?", "Yes. Lunch and lifts are separate in the expanded panel."],
  ] as const;
  life.proofs.forEach(({ frame }, i) => {
    const [question, reply] = headings[i]!;
    threads.push({
      anchor: {
        kind: "element",
        boardId: website,
        frameId: frame.id,
        vid: Vid.parse("heading1"),
        rx: 0.92,
        ry: 0.35,
        fallback: { x: frame.x + frame.w / 2, y: frame.y + frame.h / 2 },
      },
      question,
      reply,
    });
  });
  pin(
    workshop,
    204,
    3150,
    "Can the first bus make this start?",
    "I’ll check the June service from San Vigilio.",
    "The arrival brief leaves fifteen minutes between meeting and departure.",
  );
  pin(
    workshop,
    1510,
    3390,
    "Have we named our lunch stop?",
    "Yes, the lunch sketch now uses Rifugio Fanes.",
  );
  pin(
    workshop,
    385,
    4010,
    "Which arrival card works outside?",
    "Let’s compare them at the bus shelter on Friday.",
    "The compact version puts 08:00 first. The adopted version leads with the valley.",
  );
  pin(
    workshop,
    1640,
    4350,
    "Is the group size in the reminder?",
    "Both alternatives mention a table for eight.",
  );
  pin(
    life.map,
    460,
    1110,
    "Should we pair Seceda with a village?",
    "I’ll try Ortisei in the photo caption.",
  );
  pin(
    life.map,
    965,
    1460,
    "Do we show walking time in the shortlist?",
    "Yes, the Fanes card gives six hours beside the distance.",
  );
  pin(
    life.map,
    1480,
    1090,
    "Can the guide take the last place?",
    "Let’s ask the booking desk how they count guides.",
  );
  pin(
    life.map,
    2400,
    820,
    "Does the reminder cover allergies?",
    "Yes, the lunch options ask about diet at confirmation.",
  );
  pin(
    life.mood,
    394,
    236,
    "Will a title fit over Seceda?",
    "I’ll try it in the clear patch of sky on the left.",
  );
  pin(
    life.mood,
    1400,
    344,
    "Are the reflections at Braies intentional?",
    "Yes. The narrow highlights set the water apart from the cliffs.",
  );
  pin(
    life.mood,
    1970,
    1255,
    "Can we proof pine on uncoated stock?",
    "I’ll take the swatch to the printer in Bressanone.",
  );
  pin(life.mood, 562, 1910, "Do captions keep the time?", "Yes. The Badia sample includes 06:15.");
  pin(
    life.sprint,
    215,
    452,
    "Can we invite the same five walkers back?",
    "I’ll ask them after the June trip.",
    "The first test covered the itinerary. Try the expanded meeting panel next.",
  );
  pin(
    life.sprint,
    1530,
    428,
    "Are lift charges included in the guide fee?",
    "No. We now list lifts separately on Prices.",
  );
  pin(
    life.sprint,
    2100,
    688,
    "Who will confirm the kitchen deadline?",
    "Lea will call the hut before 10 June.",
    "Lunch requests took three votes, the highest total in the retro.",
  );
  pin(
    life.sprint,
    2480,
    708,
    "Do we have an owner for the stop photo?",
    "Theo is taking it on 11 June.",
  );
  return threads;
}

export async function discuss(
  comments: CommentsService,
  projectId: string,
  participants: string[],
  notes: Thread[],
) {
  const reviews = [];
  for (const [i, note] of notes.entries()) {
    const author = participants[i % participants.length]!;
    const reviewer = participants[(i + 1) % participants.length]!;
    const thread = await comments.post(projectId, author, {
      anchor: note.anchor,
      body: CommentBody.parse({
        nodes: [
          { type: "mention", userId: reviewer },
          { type: "text", text: " " + note.question },
        ],
      }),
    });
    const route = { projectId, threadId: thread.id };
    const reply = await comments.post(projectId, reviewer, {
      threadId: thread.id,
      body: { nodes: [{ type: "text", text: note.reply }] },
    });
    await comments.change({ ...route, commentId: thread.comment.id }, reviewer, {
      kind: "reaction",
      emoji: "👍",
      add: true,
    });
    await comments.change({ ...route, commentId: reply.comment.id }, author, {
      kind: "reaction",
      emoji: i % 2 ? "🙌" : "👀",
      add: true,
    });
    if (i % 2) await comments.status(route, author, "resolved");
    if (note.followUp)
      reviews.push({ ...route, boardId: note.anchor.boardId, text: note.followUp });
  }
  return reviews;
}

// A standalone seed can run with just the worker. Only a live local MCP server can
// create genuine sessions. Never replay a comment after an ambiguous transport failure.
export async function agentReviews(
  tokens: ApiTokensService,
  url: string,
  workspace: string,
  users: string[],
  reviews: Awaited<ReturnType<typeof discuss>>,
) {
  const endpoint = new URL(url);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)) {
    process.stdout.write("Alto agent review skipped (local MCP required)\n");
    return;
  }
  const health = await fetch(new URL("/health", endpoint), {
    signal: AbortSignal.timeout(1500),
    redirect: "error",
  }).catch(() => null);
  if (!health?.ok) {
    process.stdout.write(
      "Alto agent review skipped (start local MCP and collab to include sessions)\n",
    );
    return;
  }
  for (const [i, { projectId, threadId, text, boardId }] of reviews.entries()) {
    const user = users[i % users.length]!;
    const name = i % 2 ? "Review Agent" : "Desk Agent";
    const client = new Client({ name, version: "1.0.0" });
    const { secret, token } = await tokens.create(workspace, user, {
      name,
      scopes: ["read", "comment"],
      expiresInDays: 7,
    });
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL("/mcp", endpoint), {
          requestInit: { headers: { authorization: "Bearer " + secret }, redirect: "error" },
        }),
      );
      const read = await client.callTool({
        name: "board.get",
        arguments: { projectId, boardId, types: ["sticky", "section"] },
      });
      if (read.isError) {
        const error = read.structuredContent as { message?: string } | undefined;
        if (error?.message?.startsWith("Agent sessions are disabled")) {
          process.stdout.write("Alto agent review skipped (local agent sessions disabled)\n");
          return;
        }
        throw new Error("Alto agent could not read the board");
      }
      const reply = await client.callTool({
        name: "comment.reply",
        arguments: { projectId, threadId, body: { nodes: [{ type: "text", text }] } },
      });
      if (reply.isError) throw new Error("Alto agent could not post the review");
    } finally {
      try {
        await client.close();
      } finally {
        await tokens.revoke(workspace, user, token.id);
      }
    }
  }
}
