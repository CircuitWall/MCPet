import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["mcp/server.mjs"],
  stderr: "pipe",
});

transport.stderr?.on("data", (chunk) => process.stderr.write(chunk));

const client = new Client({ name: "mcpet-smoke", version: "0.1.0" });

// Hoisted so the finally block can put the pet back even if a step throws.
let startCenter = null;

try {
  await client.connect(transport);
  const listed = await client.listTools();
  console.log("TOOLS:", listed.tools.map((tool) => tool.name).join(", "));

  const status = await client.callTool({ name: "pet_status", arguments: {} });
  const statusData = status.structuredContent ?? {};
  console.log("STATUS:", JSON.stringify(statusData ?? status.content, null, 2));
  const startWindow = statusData.window;
  const startScale = statusData.settings?.scale ?? 1.5;
  const frameHeight = statusData.pet?.frame?.height ?? 208;
  startCenter = startWindow
    ? {
        x: Math.round(startWindow.x + startWindow.width / 2),
        y: Math.round(startWindow.y + startWindow.height - (frameHeight * startScale) / 2),
      }
    : null;

  const actions = await client.callTool({ name: "pet_actions", arguments: {} });
  const actionsData = actions.structuredContent ?? {};
  console.log(
    "ACTIONS:",
    JSON.stringify(actionsData.actions?.map((action) => action.id), null, 2),
    "LOOK_SUPPORTED:",
    actionsData.look?.supported === true,
  );

  const event = await client.callTool({
    name: "pet_event",
    arguments: { event_type: "thinking", message: "MCP event bridge is alive." },
  });
  console.log("EVENT:", JSON.stringify(event.structuredContent ?? event.content, null, 2));

  const act = await client.callTool({
    name: "pet_act",
    arguments: { action_id: "waving" },
  });
  console.log("ACT:", JSON.stringify(act.structuredContent ?? act.content, null, 2));

  const script = await client.callTool({
    name: "pet_script",
    arguments: {
      name: "smoke",
      steps: [
        { action_id: "waving", message: "Script step one.", duration_ms: 1200 },
        { event_type: "success", message: "Script step two.", duration_ms: 800 },
      ],
    },
  });
  console.log("SCRIPT:", JSON.stringify(script.structuredContent ?? script.content, null, 2));

  const scriptStatus = await client.callTool({ name: "pet_status", arguments: {} });
  console.log(
    "SCRIPT_STATUS:",
    JSON.stringify(
      {
        script: scriptStatus.structuredContent?.script ?? null,
        action: scriptStatus.structuredContent?.action ?? null,
      },
      null,
      2,
    ),
  );

  const timedAct = await client.callTool({
    name: "pet_act",
    arguments: { action_id: "waving", duration_ms: 600 },
  });
  console.log("ACT_DURATION:", JSON.stringify(timedAct.structuredContent ?? timedAct.content, null, 2));

  const say = await client.callTool({
    name: "pet_say",
    arguments: { text: "MCPet MCP bridge is alive.", url: "http://127.0.0.1:4312" },
  });
  console.log("SAY:", JSON.stringify(say.structuredContent ?? say.content, null, 2));

  const move = await client.callTool({
    name: "pet_move",
    arguments: { x: 480, y: 360, speed: 1000 },
  });
  console.log("MOVE:", JSON.stringify(move.structuredContent ?? move.content, null, 2));

  const moveDeadline = Date.now() + 5_000;
  let moving = move.structuredContent?.moving === true;
  while (moving && Date.now() < moveDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const current = await client.callTool({ name: "pet_status", arguments: {} });
    moving = current.structuredContent?.moving === true;
  }
  console.log("MOVE_DONE:", !moving);

  const scale = await client.callTool({
    name: "pet_scale",
    arguments: { scale: statusData.settings?.scale ?? 1.5 },
  });
  console.log("SCALE:", JSON.stringify(scale.structuredContent ?? scale.content, null, 2));

  if (actionsData.look?.supported === true) {
    const look = await client.callTool({
      name: "pet_look",
      arguments: { angle: 90 },
    });
    console.log("LOOK:", JSON.stringify(look.structuredContent ?? look.content, null, 2));
  } else {
    console.log("LOOK: skipped (active pet is a V1 atlas with no look rows)");
  }

  const stop = await client.callTool({ name: "pet_stop", arguments: {} });
  console.log("STOP:", JSON.stringify(stop.structuredContent ?? stop.content, null, 2));
} finally {
  if (startCenter) {
    try {
      const restored = await client.callTool({
        name: "pet_move",
        arguments: startCenter,
      });
      console.log(
        "MOVE_RESTORED:",
        JSON.stringify(restored.structuredContent ?? restored.content, null, 2),
      );
    } catch (error) {
      console.error("MOVE_RESTORE_FAILED:", error instanceof Error ? error.message : error);
    }
  }
  await client.close();
}
