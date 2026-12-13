import { describe, expect, it } from "vitest";
import {
  agentCollabToken,
  agentLabel,
  generateAgentSessionSecret,
  hashAgentSessionSecret,
  parseAgentCollabToken,
} from ".";

const SESSION = "6f1c1d0e-6a0b-4c43-9a51-3b0b5e3f2a10";

describe("agent collab tokens", () => {
  const { secret } = generateAgentSessionSecret();

  it("round-trips the session id, its secret and the agent credential", () => {
    const credential = {
      sessionId: SESSION,
      sessionSecret: secret,
      agentToken: "agent:with:colons",
    };
    expect(parseAgentCollabToken(agentCollabToken(credential))).toEqual(credential);
  });

  it("rejects tokens that are not agent tokens or lack a part", () => {
    expect(parseAgentCollabToken("plain-service-token")).toBeNull();
    expect(parseAgentCollabToken(`agent:not-a-uuid:${secret}:token`)).toBeNull();
    // The session id alone, as presence publishes it, plus a credential.
    expect(parseAgentCollabToken(`agent:${SESSION}:token`)).toBeNull();
    expect(parseAgentCollabToken(`agent:${SESSION}:${secret}:`)).toBeNull();
    expect(parseAgentCollabToken(`agent:${SESSION}:${secret.slice(1)}x:token`)).not.toBeNull();
  });

  it("stores only a hash of the session secret", () => {
    const generated = generateAgentSessionSecret();
    expect(generated.hash).toBe(hashAgentSessionSecret(generated.secret));
    expect(generated.hash).not.toContain(generated.secret);
    expect(generateAgentSessionSecret().secret).not.toBe(generated.secret);
  });
});

describe("agentLabel", () => {
  it("joins the client and the user", () => {
    expect(agentLabel("Desk Agent", "Maya")).toBe("Desk Agent · Maya");
  });

  it("fits the presence name limit", () => {
    expect(agentLabel("c".repeat(200), "Gabry")).toHaveLength(120);
  });
});
