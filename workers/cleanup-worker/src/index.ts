interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
}

export default {
  async scheduled(
    _controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext
  ): Promise<void> {
    const now = Math.floor(Date.now() / 1000);

    try {
      const { results } = await env.DB.prepare(
        "SELECT id, r2_key FROM drops WHERE deleted_at IS NULL AND expires_at < ?"
      )
        .bind(now)
        .all<{ id: string; r2_key: string }>();

      for (const row of results) {
        try {
          await env.BUCKET.delete(row.r2_key);
        } catch (e) {
          console.error(`Failed to delete R2 object ${row.r2_key}:`, e);
        }

        await env.DB.prepare(
          "UPDATE drops SET deleted_at = ? WHERE id = ?"
        )
          .bind(now, row.id)
          .run();
      }

      if (results.length > 0) {
        console.log(`Cleaned up ${results.length} expired drops`);
      }
    } catch (e) {
      console.error("Cleanup failed:", e);
      throw e;
    }
  },
};
