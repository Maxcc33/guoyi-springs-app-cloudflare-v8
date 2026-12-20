import {
  runPublisher,
  PublisherEnv,
} from "../../../functions/_shared/ai-content-publisher";
export default {
  async scheduled(
    controller: ScheduledController,
    env: PublisherEnv,
    ctx: ExecutionContext,
  ) {
    ctx.waitUntil(
      runPublisher(env, new Date(controller.scheduledTime).toISOString()).then(
        (result) => {
          console.log("ai-content-publisher", JSON.stringify(result));
        },
      ),
    );
  },
  // Deliberately no HTTP publishing API.
  async fetch(): Promise<Response> {
    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<PublisherEnv>;
