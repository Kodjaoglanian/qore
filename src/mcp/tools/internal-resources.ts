import type { ToolDef } from "../registry.js";
import { Orchestrator } from "../../core/orchestrator.js";
import { getContainers, getDockerImages } from "../../core/probe/docker.js";
import { getHostInfo, formatBytes } from "../../core/probe/system.js";

const orchestrator = new Orchestrator();

/** Internal resource implementations executed by the daemon, not exposed in tools/list. */
export const internalResourceTools: ToolDef[] = [
  {
    name: "__resource_probe_latest",
    description: "Internal probe resource",
    inputSchema: { type: "object", properties: {} },
    handler: async () => {
      const probe = await orchestrator.runProbe();
      return JSON.stringify({
        timestamp: probe.timestamp,
        ports: probe.ports.length,
        containers: probe.containers.length,
        images: probe.dockerImages.length,
        daemons: probe.daemons.length,
        processes: probe.processes.length,
        services: probe.services.length,
      }, null, 2);
    },
  },
  {
    name: "__resource_docker_containers",
    description: "Internal Docker containers resource",
    inputSchema: { type: "object", properties: {} },
    handler: async () => JSON.stringify(await getContainers(), null, 2),
  },
  {
    name: "__resource_docker_images",
    description: "Internal Docker images resource",
    inputSchema: { type: "object", properties: {} },
    handler: async () => JSON.stringify(await getDockerImages(), null, 2),
  },
  {
    name: "__resource_system_info",
    description: "Internal system info resource",
    inputSchema: { type: "object", properties: {} },
    handler: async () => {
      const host = await getHostInfo();
      if (!host) return JSON.stringify({ error: "unavailable" });
      return JSON.stringify({
        hostname: host.hostname,
        os: host.os,
        kernel: host.kernel,
        uptime: host.uptime,
        cpuCores: host.cpuCores,
        cpuModel: host.cpuModel,
        memoryUsed: formatBytes(host.memoryUsed),
        memoryTotal: formatBytes(host.memoryTotal),
        loadAvg: host.loadAvg,
        disks: host.disks,
      }, null, 2);
    },
  },
];
