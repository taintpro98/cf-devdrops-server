interface Env {
  DB: D1Database;
}

interface DownloadEvent {
  dropId: string;
  type: "download";
}

export default {
  async queue(
    batch: MessageBatch<DownloadEvent>,
    env: Env
  ): Promise<void> {
    const counts = new Map<string, number>();

    for (const msg of batch.messages) {
      try {
        const body = msg.body;
        if (body?.type === "download" && body?.dropId) {
          counts.set(body.dropId, (counts.get(body.dropId) ?? 0) + 1);
        }
        msg.ack();
      } catch (e) {
        console.error("Failed to process message:", e);
        msg.retry();
      }
    }

    for (const [dropId, count] of counts) {
      try {
        await env.DB.prepare(
          "UPDATE drops SET download_count = download_count + ? WHERE id = ?"
        )
          .bind(count, dropId)
          .run();
      } catch (e) {
        console.error(`Failed to update drop ${dropId}:`, e);
      }
    }
  },
};
