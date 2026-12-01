import { VaultClient } from "./vault-client.js";

const vaultClient = new VaultClient();

export interface ResourceDef {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
  read: () => Promise<string>;
}

export async function listResources(): Promise<Array<{
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}>> {
  const defs = await getResourceDefs();
  return defs.map(d => ({ uri: d.uri, name: d.name, description: d.description, mimeType: d.mimeType }));
}

export async function readResource(uri: string): Promise<string> {
  const defs = await getResourceDefs();
  const def = defs.find(d => d.uri === uri);
  if (!def) throw new Error(`Resource not found: ${uri}`);
  return def.read();
}

async function getResourceDefs(): Promise<ResourceDef[]> {
  return [
    {
      uri: "qore://connections",
      name: "Connections",
      description: "List all saved connections (metadata only, no secrets)",
      mimeType: "application/json",
      read: async () => {
        const resp = await vaultClient.listConnections();
        if ("error" in resp) return JSON.stringify({ error: resp.error });
        return JSON.stringify(resp.connections, null, 2);
      },
    },
    {
      uri: "qore://probe/latest",
      name: "Latest Probe",
      description: "Latest infrastructure probe snapshot",
      mimeType: "application/json",
      read: async () => {
        return vaultClient.exec("__resource_probe_latest", {});
      },
    },
    {
      uri: "qore://docker/containers",
      name: "Docker Containers",
      description: "Current Docker container list",
      mimeType: "application/json",
      read: async () => {
        return vaultClient.exec("__resource_docker_containers", {});
      },
    },
    {
      uri: "qore://docker/images",
      name: "Docker Images",
      description: "Current Docker image list",
      mimeType: "application/json",
      read: async () => {
        return vaultClient.exec("__resource_docker_images", {});
      },
    },
    {
      uri: "qore://system/info",
      name: "System Info",
      description: "Current system information (hostname, OS, CPU, memory, disks)",
      mimeType: "application/json",
      read: async () => {
        return vaultClient.exec("__resource_system_info", {});
      },
    },
  ];
}
