import { api } from "../../api/client";

// linkWhenKnown links a thread just created, waiting for it when it runs on
// another node and has not reached this one yet.
export async function linkWhenKnown(thread: string, artifact: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await api.artifacts.link(thread, artifact);
      return;
    } catch (e) {
      if (attempt >= 20) throw e;
      await new Promise((done) => setTimeout(done, 500));
    }
  }
}

// linkArtifacts links what a sent message refers to. The message already names
// it for the agent, so a link that fails does not count as a failed message.
export const linkArtifacts = (thread: string, artifacts: string[]) =>
  Promise.allSettled([...new Set(artifacts)].map((id) => linkWhenKnown(thread, id)));
