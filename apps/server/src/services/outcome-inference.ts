import type { InferenceModelSelection } from "@outcomego/contracts";
import type { ComputerInferenceRequest, ComputerInferenceResponse } from "@outcomego/contracts/service-protocol";
import { COMPUTER_API_PATHS } from "@outcomego/contracts/service-protocol";
import type { AgentDataStore } from "@outcomego/messaging";

export type OutcomeInference = (input: Pick<ComputerInferenceRequest, "kind" | "instructions" | "prompt">,
  signal?: AbortSignal) => Promise<ComputerInferenceResponse>;

export function outcomeInference(
  agentData: Pick<AgentDataStore, "loadInferenceSettings">,
  computerJson: <T>(path: string, init: RequestInit) => Promise<T>,
  loadUtilityModel?: () => Promise<InferenceModelSelection | null>
): OutcomeInference {
  const invoke = (
    input: Pick<ComputerInferenceRequest, "kind" | "instructions" | "prompt">,
    model: string,
    reasoning: string,
    signal?: AbortSignal
  ) =>
    computerJson<ComputerInferenceResponse>(COMPUTER_API_PATHS.inference, {
      method: "POST",
      body: JSON.stringify({ ...input, timeoutMs: 60_000, model, reasoning }),
      signal: AbortSignal.any([AbortSignal.timeout(75_000), ...(signal ? [signal] : [])]),
    });

  return async (input, signal) => {
    const [globalSettings, utilityModel] = await Promise.all([
      agentData.loadInferenceSettings(),
      loadUtilityModel ? loadUtilityModel().catch(() => null) : Promise.resolve(null),
    ]);
    if (utilityModel?.providerId && utilityModel.modelId) {
      const utilityRef = `${utilityModel.providerId}/${utilityModel.modelId}`;
      const globalRef = `${globalSettings.providerId}/${globalSettings.modelId}`;
      const utilityReasoning = utilityModel.reasoning ?? globalSettings.reasoning;
      try {
        return await invoke(input, utilityRef, utilityReasoning, signal);
      } catch (error) {
        if (signal?.aborted || utilityRef === globalRef) throw error;
        // Utility model may have expired auth or become unavailable; fall back to global inference.
      }
    }
    return invoke(
      input,
      `${globalSettings.providerId}/${globalSettings.modelId}`,
      globalSettings.reasoning,
      signal
    );
  };
}
