import { describe, expect, it } from "vitest";
import { bridgeName, bridgesOff } from "./bridges";

describe("pontes", () => {
  it("só avisa o que o daemon diz que está desligado", () => {
    const bridges = [
      { id: "github", enabled: true },
      { id: "azure-devops", enabled: false },
    ];
    expect(bridgesOff(bridges, ["github", "azure-devops", "jira"])).toEqual(["azure-devops"]);
    expect(bridgesOff(undefined, ["github"])).toEqual([]);
  });

  it("dá nome às pontes conhecidas e mantém o id das outras", () => {
    expect(bridgeName("aws-logs")).toBe("AWS Logs");
    expect(bridgeName("jira")).toBe("jira");
  });
});
