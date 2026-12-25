// The executor's checklist: verify, re-check presence, claim the nonce once,
// call the provider once, record what happened. Every step fails closed and
// nothing here ever issues a second provider call.

import { verifyAssertion, type Assertion } from "@araxia/verify";
import { buildCommitment, encodeMemo } from "../commitment";
import { claimAssertion, finishExecution, getExecutionByNonce, insertExecution, logEvent, logSecurity } from "../db";
import { latestEvidence } from "../evidence";
import { getIssuer } from "../issuer";
import { evidenceIsFresh } from "../policy";
import { wearerHalted, wearerRange } from "../wearers";
import type { ExecOutcome, Executor } from "./types";

export type ExecResult =
  | { outcome: "DENIED"; reason: string; step: "verify" | "presence" | "claim" }
  | {
      outcome: "EXECUTED";
      status: ExecOutcome["status"];
      providerRef: string | null;
      executionId: number;
      response: unknown;
      note?: string;
    };

function denied(nonce: string, step: "verify" | "presence" | "claim", reason: string): ExecResult {
  logEvent("execution.denied", { nonce, step, reason });
  logSecurity("execution.denied", { nonce, step, reason });
  return { outcome: "DENIED", step, reason };
}

export async function runExecution(assertion: Assertion, executor: Executor, claimedBy: string): Promise<ExecResult> {
  const issuer = getIssuer();
  const verdict = verifyAssertion(assertion, {
    issuerPublicKeyHex: issuer.publicKeyHex,
    expectedKid: issuer.kid,
    expectedAud: executor.aud,
  });
  if (!verdict.ok) {
    return denied(assertion.nonce, "verify", verdict.reason);
  }

  if (wearerHalted()) {
    logEvent("execution.denied", { nonce: assertion.nonce, step: "presence", reason: "wearer changed" });
    logSecurity("execution.denied", { nonce: assertion.nonce, step: "presence", reason: "wearer changed" });
    return { outcome: "DENIED", step: "presence", reason: "user has been changed; switch wearer before executing" };
  }

  const ev = latestEvidence(assertion.sub);
  if (!evidenceIsFresh(ev, Date.now())) {
    const reason = ev ? "presence evidence older than 3 s at execution" : "no fresh presence evidence";
    return denied(assertion.nonce, "presence", reason);
  }
  if (ev.presence !== "READY") {
    const reason = `presence ${ev.presence} at execution`;
    return denied(assertion.nonce, "presence", reason);
  }

  if (!claimAssertion(assertion.nonce, claimedBy)) {
    const prior = getExecutionByNonce(assertion.nonce);
    const reason = prior ? `nonce already claimed (execution ${prior.id}, ${prior.status})` : "nonce already claimed";
    return denied(assertion.nonce, "claim", reason);
  }

  const executionId = insertExecution(
    assertion.nonce,
    executor.rail,
    JSON.stringify({ action: assertion.action, nonce: assertion.nonce }),
  );
  const commitment = buildCommitment(assertion, ev, wearerRange(assertion.sub));
  const outcome = await executor.execute(assertion.action, assertion.nonce, {
    assertion,
    commitment,
    memo: encodeMemo(commitment),
  });
  finishExecution(executionId, outcome.status, outcome.providerRef, JSON.stringify(outcome.response ?? null));
  logEvent("execution.finished", { nonce: assertion.nonce, status: outcome.status, execution_id: executionId });

  return {
    outcome: "EXECUTED",
    status: outcome.status,
    providerRef: outcome.providerRef,
    executionId,
    response: outcome.response,
    ...(outcome.note !== undefined ? { note: outcome.note } : {}),
  };
}
