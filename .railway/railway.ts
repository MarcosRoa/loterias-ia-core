import { defineRailway, github, preserve, project, service } from "railway/iac";
// This repository manages only its own resources in the environment. Other
// repositories export their own partial name.
// See https://docs.railway.com/infrastructure-as-code#multi-repo-projects
export const partial = "loterias-ia-core";
export default defineRailway(() => {
    const loteriasIaCore = service("loterias-ia-core", {
        source: github("MarcosRoa/loterias-ia-core", { branch: "main", checkSuites: false }),
        build: { buildCommand: "npm install && npm run build", buildEnvironment: "V3", builder: "NIXPACKS" },
        start: "npm start",
        replicas: { "iad": 1 }
    });
    return project("strong-happiness", {
        resources: [loteriasIaCore],
        variables: { managed: false }
    });
});
