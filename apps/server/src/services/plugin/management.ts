import { createHash } from "node:crypto";
import {
  ApiError,
  type PluginManagementView,
  type PluginPackageView,
  type PluginSkillInput,
} from "@outcomego/contracts";
import type { Prisma, PrismaClient } from "@outcomego/db";
import { DuplicateSkillError, type AgentDataStore } from "@outcomego/messaging";
import { Effect } from "effect";
import {
  environmentFields,
  exportPackage,
  fieldsForConnector,
  importPackage,
  packageChanges,
  parsePluginDefinition,
  validatePackageFiles,
  type PackagePreview,
  type PluginDefinition,
} from "@outcomego/plugin-sdk";
import { exportPackageArchive, importPackageArchive } from "@outcomego/plugin-sdk/archive";
import { parseOutcomeGoMarketplace } from "../../plugins/outcomego-marketplace";
import { resolveUpstreamPlugin } from "../../plugins/upstream-package";
import { serviceEffect, toJson } from "../service-utils";
import { retainPluginEnvironment } from "../process-secrets";
import { assertPluginEnvironmentAvailable } from "./installations";
import { migrateLegacyBitwardenInstallation } from "./bitwarden-migration";
import {
  canonicalJson,
  definitionFromManifest,
  jsonObject,
  stringArray,
} from "./values";

export const pluginDigest = (definition: PluginDefinition): string =>
  createHash("sha256").update(canonicalJson(definition)).digest("hex");

async function fetchPackageResource(value: string): Promise<{ bytes: Uint8Array; url: string }> {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ApiError(400, "plugin_url_invalid", "Enter a valid package or repository URL");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new ApiError(
      400,
      "plugin_url_invalid",
      "Use an HTTP(S) URL without embedded credentials"
    );
  if (url.hostname === "github.com") {
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length === 2)
      url = new URL(`https://api.github.com/repos/${parts[0]}/${parts[1]}/zipball`);
    else if (parts[2] === "tree" && parts.length === 4)
      url = new URL(
        `https://api.github.com/repos/${parts[0]}/${parts[1]}/zipball/${encodeURIComponent(parts[3]!)}`
      );
  }
  const response = await fetch(url, {
    signal: AbortSignal.timeout(30_000),
    headers: { "User-Agent": "OutcomeGo-Plugins" },
  });
  if (!response.ok)
    throw new ApiError(
      400,
      "plugin_source_failed",
      `Package source returned HTTP ${response.status}`
    );
  if (Number(response.headers.get("content-length")) > 20 * 1024 * 1024)
    throw new ApiError(413, "plugin_package_too_large", "Package exceeds 20 MB");
  const reader = response.body?.getReader();
  if (!reader) throw new ApiError(400, "plugin_source_empty", "Package source returned no content");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value: chunk, done } = await reader.read();
      if (done) break;
      size += chunk.length;
      if (size > 20 * 1024 * 1024)
        throw new ApiError(413, "plugin_package_too_large", "Package exceeds 20 MB");
      chunks.push(chunk);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return { bytes, url: response.url };
}

/** Strict x.y.z comparison: anything else never counts as an automatic update. */
const newerVersion = (next: string, current: string): boolean => {
  const parse = (value: string) => /^(\d+)\.(\d+)\.(\d+)$/.exec(value)?.slice(1).map(Number);
  const [candidate, installed] = [parse(next), parse(current)];
  if (!candidate || !installed) return false;
  for (let index = 0; index < 3; index++)
    if (candidate[index] !== installed[index]) return candidate[index]! > installed[index]!;
  return false;
};

export type ReleasedPluginUpdate = { key: string; from: string; to: string; reconnect: string[] };

export class PluginManagement {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly bundled: () => Promise<PluginDefinition[]>,
    private readonly install: (key: string) => Promise<unknown>,
    private readonly sync: () => Promise<void>,
    private readonly stop: (id: string, transport: string) => Promise<void>,
    private readonly skillLibrary?: Pick<
      AgentDataStore,
      "listSkills" | "saveLibrarySkill" | "deleteLibrarySkill"
    >,
    /** Runs inside the transaction that deletes connections, before the delete. */
    private readonly beforeConnectionsRemoved?: (tx: Prisma.TransactionClient, connectionIds: string[]) => Promise<void>
  ) {}

  private library = () => {
    if (!this.skillLibrary)
      throw new ApiError(503, "skill_library_unavailable", "The skill library is not available");
    return this.skillLibrary;
  };

  catalog = async (): Promise<PluginDefinition[]> => {
    const [bundled, sources, drafts] = await Promise.all([
      this.bundled(),
      this.prisma.pluginSource.findMany({ orderBy: { createdAt: "asc" } }),
      this.prisma.pluginDraft.findMany({ orderBy: { updatedAt: "asc" } }),
    ]);
    const plugins = new Map(bundled.map((plugin) => [plugin.key, plugin]));
    for (const source of sources) {
      try {
        for (const plugin of parseOutcomeGoMarketplace(source.manifest).plugins)
          if (!plugins.has(plugin.key))
            plugins.set(plugin.key, { ...plugin, sourceUrl: source.url });
      } catch {
        /* Retain successful snapshots only. */
      }
    }
    for (const draft of drafts) {
      const plugin = parsePluginDefinition(draft.definition);
      plugins.set(plugin.key, plugin);
    }
    return [...plugins.values()];
  };

  overview = () =>
    serviceEffect(async (): Promise<PluginManagementView> => {
      const [sources, drafts, skills] = await Promise.all([
        this.prisma.pluginSource.findMany({ orderBy: { createdAt: "asc" } }),
        this.prisma.pluginDraft.findMany({ orderBy: { updatedAt: "desc" } }),
        // The same library the Bots read their agent_skills catalog from.
        this.skillLibrary ? this.skillLibrary.listSkills() : Promise.resolve([]),
      ]);
      return {
        sources: sources.map((source) => ({
          id: source.id,
          name: source.name,
          url: source.url,
          status: source.status,
          error: source.error,
          refreshedAt: source.refreshedAt?.toISOString() ?? null,
          pluginCount: Array.isArray(jsonObject(source.manifest).plugins)
            ? (jsonObject(source.manifest).plugins as unknown[]).length
            : 0,
        })),
        drafts: drafts.map((draft) => ({
          id: draft.id,
          name: draft.name,
          definition: parsePluginDefinition(draft.definition),
          warnings: stringArray(draft.warnings),
          format: "outcomego",
          sourceUrl: draft.sourceUrl,
          digest: pluginDigest(parsePluginDefinition(draft.definition)),
          updatedAt: draft.updatedAt.toISOString(),
        })),
        skills,
      };
    });

  private savePreview = async (preview: PackagePreview, sourceUrl?: string, id?: string) => {
    // The preview itself is never merged with live connection credentials.
    const data = {
      name: preview.definition.name,
      definition: toJson(preview.definition),
      warnings: toJson(preview.warnings),
      sourceUrl: sourceUrl ?? null,
    };
    id ??= (
      await this.prisma.pluginDraft.findFirst({
        where: { definition: { path: ["key"], equals: preview.definition.key } },
        select: { id: true },
      })
    )?.id;
    const draft = id
      ? await this.prisma.pluginDraft.update({ where: { id }, data })
      : await this.prisma.pluginDraft.create({ data });
    return { ...preview, id: draft.id, digest: pluginDigest(preview.definition) };
  };
  importFiles = (files: Record<string, string>, sourceUrl?: string) =>
    serviceEffect(async () => this.savePreview(importPackage(files), sourceUrl));
  importArchive = (bytes: Uint8Array) =>
    serviceEffect(async () => this.savePreview(importPackageArchive(bytes)));
  importUrl = (url: string) =>
    serviceEffect(async () => {
      const resource = await fetchPackageResource(url);
      const preview =
        resource.bytes[0] === 0x50 && resource.bytes[1] === 0x4b
          ? importPackageArchive(resource.bytes)
          : importPackage({ "plugin.json": new TextDecoder().decode(resource.bytes) });
      preview.definition.sourceUrl = url;
      return this.savePreview(preview, url);
    });
  saveDraft = (id: string, definition: unknown) =>
    serviceEffect(async () => {
      const current = await this.prisma.pluginDraft.findUnique({ where: { id } });
      if (!current) throw new ApiError(404, "plugin_draft_missing", "Plugin draft not found");
      return this.savePreview(
        {
          definition: parsePluginDefinition(definition),
          warnings: stringArray(current.warnings),
          format: "outcomego",
        },
        current.sourceUrl ?? undefined,
        id
      );
    });
  deleteDraft = (id: string) =>
    serviceEffect(async () => {
      await this.prisma.pluginDraft.delete({ where: { id } });
      return { deleted: true };
    });
  installDraft = (id: string) =>
    serviceEffect(async () => {
      const draft = await this.prisma.pluginDraft.findUnique({ where: { id } });
      if (!draft) throw new ApiError(404, "plugin_draft_missing", "Plugin draft not found");
      const plugin = parsePluginDefinition(draft.definition);
      const installed = await this.prisma.pluginInstallation.findUnique({
        where: { pluginKey: plugin.key },
      });
      if (installed)
        throw new ApiError(
          409,
          "plugin_already_installed",
          "Review and apply this package as an update from Installed plugins"
        );
      return this.install(plugin.key);
    });
  exportDraft = (id: string) =>
    serviceEffect(async () => {
      const draft = await this.prisma.pluginDraft.findUnique({ where: { id } });
      if (!draft) throw new ApiError(404, "plugin_draft_missing", "Plugin draft not found");
      return exportPackageArchive(parsePluginDefinition(draft.definition));
    });
  exportInstalled = (key: string) =>
    serviceEffect(async () => exportPackageArchive(await this.installedDefinition(key)));

  private async validateSourceKeys(plugins: readonly PluginDefinition[], ownSourceId?: string) {
    const [bundled, sources] = await Promise.all([
      this.bundled(),
      this.prisma.pluginSource.findMany({ where: ownSourceId ? { id: { not: ownSourceId } } : {} }),
    ]);
    const owners = new Map(bundled.map((plugin) => [plugin.key, "the bundled catalog"]));
    for (const source of sources)
      for (const plugin of parseOutcomeGoMarketplace(source.manifest).plugins)
        owners.set(plugin.key, source.name);
    for (const plugin of plugins) {
      const owner = owners.get(plugin.key);
      if (owner)
        throw new ApiError(
          409,
          "plugin_source_conflict",
          `Plugin key ${plugin.key} already belongs to ${owner}. Use a distinct package key or update its existing source.`
        );
    }
  }

  addSource = (url: string, name?: string) =>
    serviceEffect(async () => {
      const resource = await fetchPackageResource(url);
      const manifest = parseOutcomeGoMarketplace(
        JSON.parse(new TextDecoder().decode(resource.bytes))
      );
      await this.validateSourceKeys(manifest.plugins);
      const source = await this.prisma.pluginSource.create({
        data: {
          url,
          name: name?.trim() || new URL(url).hostname,
          manifest: toJson(manifest),
          status: "ready",
          refreshedAt: new Date(),
        },
      });
      return { id: source.id };
    });
  updateSource = (id: string, url: string, name?: string) =>
    serviceEffect(async () => {
      const existing = await this.prisma.pluginSource.findUnique({ where: { id } });
      if (!existing) throw new ApiError(404, "plugin_source_missing", "Source not found");
      const resource = await fetchPackageResource(url);
      const manifest = parseOutcomeGoMarketplace(
        JSON.parse(new TextDecoder().decode(resource.bytes))
      );
      await this.validateSourceKeys(manifest.plugins, id);
      await this.prisma.pluginSource.update({
        where: { id },
        data: {
          url,
          name: name?.trim() || existing.name,
          manifest: toJson(manifest),
          status: "ready",
          error: null,
          refreshedAt: new Date(),
        },
      });
      return { id };
    });
  refreshSource = (id: string) =>
    serviceEffect(async () => {
      const source = await this.prisma.pluginSource.findUnique({ where: { id } });
      if (!source) throw new ApiError(404, "plugin_source_missing", "Source not found");
      try {
        const resource = await fetchPackageResource(source.url);
        const manifest = parseOutcomeGoMarketplace(
          JSON.parse(new TextDecoder().decode(resource.bytes))
        );
        await this.validateSourceKeys(manifest.plugins, id);
        await this.prisma.pluginSource.update({
          where: { id },
          data: {
            manifest: toJson(manifest),
            status: "ready",
            error: null,
            refreshedAt: new Date(),
          },
        });
        return { refreshed: true, pluginCount: manifest.plugins.length };
      } catch (error) {
        await this.prisma.pluginSource.update({
          where: { id },
          data: {
            status: "error",
            error: error instanceof Error ? error.message.slice(0, 2000) : "Source refresh failed",
          },
        });
        throw error;
      }
    });
  deleteSource = (id: string) =>
    serviceEffect(async () => {
      await this.prisma.pluginSource.delete({ where: { id } });
      return { deleted: true };
    });

  private async installedDefinition(key: string): Promise<PluginDefinition> {
    const installation = await this.prisma.pluginInstallation.findUnique({
      where: { pluginKey: key },
    });
    const definition = definitionFromManifest(installation?.manifest);
    if (!installation || !definition)
      throw new ApiError(404, "plugin_not_installed", "Plugin not installed");
    return definition;
  }
  package = (key: string) =>
    serviceEffect(async (): Promise<PluginPackageView> => {
      const installation = await this.prisma.pluginInstallation.findUnique({
        where: { pluginKey: key },
      });
      const definition = await this.installedDefinition(key);
      const candidate = (await this.catalog()).find((plugin) => plugin.key === key);
      const next = candidate
        ? await resolveUpstreamPlugin(candidate, fetch, definition)
        : undefined;
      const digest = pluginDigest(definition);
      return {
        definition,
        digest,
        skillSyncStatus: installation?.skillSyncStatus ?? "pending",
        skillSyncError: installation?.skillSyncError ?? null,
        hasRollback: Boolean(installation?.previousManifest),
        update:
          next && pluginDigest(next) !== digest
            ? {
                definition: next,
                digest: pluginDigest(next),
                changes: packageChanges(definition, next),
              }
            : null,
      };
    });
  /**
   * Packages this release ships whole and no uploaded draft replaces. They update with OutcomeGo itself, so they
   * carry the release's trust; packages fetched from upstream at install time still need a reviewed update.
   */
  private async releasedPackages(): Promise<Map<string, PluginDefinition>> {
    const [bundled, drafts] = await Promise.all([
      this.bundled(),
      this.prisma.pluginDraft.findMany({ select: { definition: true } }),
    ]);
    const replaced = new Set(drafts.map((draft) => jsonObject(draft.definition).key));
    return new Map(
      bundled
        .filter((plugin) => plugin.upstream?.delivery !== "install" && !replaced.has(plugin.key))
        .map((plugin) => [plugin.key, plugin])
    );
  }

  /** Apply newer released packages to their installations; report the connections that were connected. */
  updateReleased = () =>
    serviceEffect(async () => {
      const released = await this.releasedPackages();
      const installations = await this.prisma.pluginInstallation.findMany({
        where: { status: "installed", pluginKey: { in: [...released.keys()] } },
        include: { connections: { select: { id: true, status: true } } },
      });
      const updated: ReleasedPluginUpdate[] = [];
      for (const installation of installations) {
        const next = released.get(installation.pluginKey)!;
        const current = definitionFromManifest(installation.manifest);
        if (!current || !newerVersion(next.version, current.version)) continue;
        try {
          await Effect.runPromise(this.update(installation.pluginKey, pluginDigest(next), false, true));
          updated.push({
            key: installation.pluginKey,
            from: current.version,
            to: next.version,
            reconnect: installation.connections
              .filter((connection) => connection.status === "ready")
              .map((connection) => connection.id),
          });
        } catch (error) {
          console.error(`Automatic update of ${installation.pluginKey} failed`, error);
        }
      }
      return updated;
    });

  update = (key: string, digest: string, rollback = false, automatic = false) =>
    serviceEffect(async () => {
      const installation = await this.prisma.pluginInstallation.findUnique({
        where: { pluginKey: key },
        include: { connections: true },
      });
      if (!installation) throw new ApiError(404, "plugin_not_installed", "Plugin not installed");
      const candidate = rollback
        ? definitionFromManifest(installation.previousManifest)
        : (await this.catalog()).find((plugin) => plugin.key === key);
      if (!candidate)
        throw new ApiError(404, "plugin_update_missing", "Package update is unavailable");
      const previous = definitionFromManifest(installation.manifest)!;
      const next = await resolveUpstreamPlugin(candidate, fetch, previous);
      if (!rollback && pluginDigest(next) !== digest)
        throw new ApiError(
          409,
          "plugin_update_changed",
          "The package changed; review the update again"
        );
      parsePluginDefinition(next);
      for (const connection of installation.connections) {
        if (jsonObject(connection.credentials).stateRemovalPending === true)
          throw new ApiError(
            409,
            "plugin_account_removal_pending",
            "Account removal must finish before updating this package."
          );
        const previousConnector = previous.connections.find(
          (connector) => connector.key === connection.connectorKey
        );
        if (
          previousConnector?.persistentState &&
          !next.connections.find((connector) => connector.key === connection.connectorKey)
            ?.persistentState
        )
          throw new ApiError(
            409,
            "plugin_update_private_storage",
            "This update would orphan private storage. Remove its accounts and uninstall the package before changing its storage declaration."
          );
      }
      await assertPluginEnvironmentAvailable(this.prisma, next);
      for (const account of installation.connections) {
        if (jsonObject(account.credentials).stateRemovalPending === true)
          throw new ApiError(409, "plugin_update_conflict", "Account removal must finish before updating this package");
        const oldConnector = previous.connections.find(connector => connector.key === account.connectorKey);
        const nextConnector = next.connections.find(connector => connector.key === account.connectorKey);
        if (oldConnector?.persistentState && !nextConnector?.persistentState)
          throw new ApiError(
            409,
            "plugin_private_storage_in_use",
            "Uninstall this package to remove its private storage before removing or disabling this connector"
          );
      }
      await Promise.all(
        installation.connections.map((connection) => this.stop(connection.id, connection.transport))
      );
      await this.prisma.$transaction(async (tx) => {
        // Match uninstall's installation-before-accounts lock order.
        await tx.$queryRaw`
          SELECT id FROM "outcomego_plugin_installation"
          WHERE id = ${installation.id}::uuid FOR UPDATE`;
        await tx.$queryRaw`
          SELECT id FROM "outcomego_plugin_connection"
          WHERE "installationId" = ${installation.id}::uuid ORDER BY id FOR UPDATE`;
        const currentAccounts = await tx.pluginConnection.findMany({
          where: { installationId: installation.id },
        });
        if (
          currentAccounts.length !== installation.connections.length ||
          currentAccounts.some(account => {
            const before = installation.connections.find(connection => connection.id === account.id);
            return !before || account.runtimeGeneration !== before.runtimeGeneration ||
              jsonObject(account.credentials).stateRemovalPending === true;
          })
        )
          throw new ApiError(409, "plugin_update_conflict", "An account changed while the package was stopping; review the update again");
        // The UI review is tied to this installed snapshot as well as the candidate digest.
        const locked = await tx.pluginInstallation.updateMany({
          where: { id: installation.id, updatedAt: installation.updatedAt, status: "installed" },
          data: {
            manifest: toJson(next),
            previousManifest: toJson(installation.manifest),
            version: next.version,
            name: next.name,
            description: next.description,
            publisher: next.publisher,
            sourceDigest: pluginDigest(next),
            skillSyncStatus: "pending",
            skillSyncError: null,
          },
        });
        if (!locked.count)
          throw new ApiError(
            409,
            "plugin_update_conflict",
            "This installation changed; review the update again"
          );
        // Stopping may await account removal or configuration on another host.
        // Claim every reviewed account before applying any changes; a stale
        // snapshot aborts the entire transaction, including the manifest update.
        for (const connection of installation.connections) {
          const claimed = await tx.pluginConnection.updateMany({
            where: {
              id: connection.id,
              runtimeGeneration: connection.runtimeGeneration,
              updatedAt: connection.updatedAt,
            },
            data: { runtimeGeneration: { increment: 1 } },
          });
          if (claimed.count !== 1)
            throw new ApiError(
              409,
              "plugin_update_conflict",
              "An account changed while updating. Refresh its state and review the update again."
            );
        }
        for (const connector of next.connections) {
          const defaults = Object.fromEntries(
            fieldsForConnector(next, connector.key)
              .filter((field) => !field.secret && field.default !== undefined)
              .map((field) => [field.key, field.default])
          );
          const setup =
            connector.setup ??
            (next.setup?.connectionKey === connector.key ? next.setup : undefined);
          const initialConfiguration = {
            ...(setup?.requiredScopes.length ? { scope: setup.requiredScopes.join(" ") } : {}),
            ...(connector.oauth?.tokenEndpointAuthMethod
              ? { tokenEndpointAuthMethod: connector.oauth.tokenEndpointAuthMethod }
              : {}),
            ...connector.configuration,
            values: defaults,
          };
          const oldDefinition = previous.connections.find(
            (candidate) => candidate.key === connector.key
          );
          const accounts = installation.connections.filter(
            (connection) => connection.connectorKey === connector.key
          );
          if (!accounts.length) {
            await tx.pluginConnection.create({
              data: {
                installationId: installation.id,
                connectorKey: connector.key,
                name: connector.name,
                endpoint: connector.endpoint,
                transport: connector.transport,
                authType: connector.auth,
                configuration: toJson(initialConfiguration),
                toolSnapshot: toJson(connector.tools),
                status: connector.auth === "none" ? "disconnected" : "needs_auth",
              },
            });
            continue;
          }
          const compatible =
            oldDefinition?.auth === connector.auth &&
            oldDefinition.transport === connector.transport &&
            oldDefinition.endpoint === connector.endpoint &&
            canonicalJson(oldDefinition.oauth?.authorizationServer) ===
              canonicalJson(connector.oauth?.authorizationServer);
          const configChanged =
            JSON.stringify(oldDefinition?.configuration) !==
            JSON.stringify(connector.configuration);
          for (const account of accounts) {
            const existingConfiguration = jsonObject(account.configuration);
            const configuration = configChanged
              ? {
                  ...initialConfiguration,
                  ...Object.fromEntries(
                    Object.entries(existingConfiguration).filter(
                      ([key, value]) =>
                        [
                          "values",
                          "clientId",
                          "scope",
                          "clientSecret",
                          "tokenEndpointAuthMethod",
                        ].includes(key) ||
                        canonicalJson(value) !== canonicalJson(oldDefinition?.configuration?.[key])
                    )
                  ),
                }
              : existingConfiguration;
            configuration.values = { ...defaults, ...jsonObject(existingConfiguration.values) };
            await tx.pluginConnection.update({
              where: { id: account.id },
              data: {
                name: connector.name,
                transport: connector.transport,
                authType: connector.auth,
                endpoint: compatible ? account.endpoint : connector.endpoint,
                configuration: toJson(configuration),
                ...(!compatible
                  ? {
                      credentials: {},
                      toolSnapshot: toJson(connector.tools),
                      status: connector.auth === "none" ? "disconnected" : "needs_auth",
                      statusMessage: "The connector changed. Review its setup and reconnect.",
                    }
                  : {
                      status: "disconnected",
                      statusMessage: "Package updated. Reconnect to refresh its tools.",
                    }),
              },
            });
          }
        }
        if (installation.pluginKey === "bitwarden") {
          await migrateLegacyBitwardenInstallation(tx, installation.id, next.connections[0]);
        }
        const removedWhere = {
          installationId: installation.id,
          connectorKey: { notIn: next.connections.map((connector) => connector.key) },
        };
        if (this.beforeConnectionsRemoved)
          await this.beforeConnectionsRemoved(tx, (await tx.pluginConnection.findMany({ where: removedWhere, select: { id: true } })).map((row) => row.id));
        await tx.pluginConnection.deleteMany({ where: removedWhere });
        await retainPluginEnvironment(
          tx,
          installation.pluginKey,
          environmentFields(next).map((field) => field.environment!)
        );
        await tx.pluginActivity.create({
          data: {
            installationId: installation.id,
            kind: rollback ? "plugin.rolled_back" : "plugin.updated",
            summary: `${rollback ? "Restored" : "Updated"} ${next.name} ${next.version}${automatic ? " with OutcomeGo" : ""}`,
          },
        });
      });
      await this.sync();
      return { updated: true, version: next.version };
    });
  retrySync = () =>
    serviceEffect(async () => {
      await this.sync();
      const failed = await this.prisma.pluginInstallation.findFirst({
        where: { status: "installed", skillSyncStatus: "error" },
        select: { skillSyncError: true },
      });
      if (failed)
        throw new ApiError(
          503,
          "plugin_skill_sync_failed",
          failed.skillSyncError ?? "Skill sync failed"
        );
      return { synced: true };
    });

  /** Saves into `workflows/`, the library every Bot already reads, so there is no second copy to sync. */
  saveSkill = (id: string | null, input: PluginSkillInput) =>
    serviceEffect(async () => {
      const library = this.library();
      const files = input.files ?? {};
      try {
        validatePackageFiles(files);
        const saved = await library.saveLibrarySkill({
          ...(id ? { id } : {}),
          name: input.name.trim(),
          description: input.description.trim(),
          body: input.body,
          files,
        });
        return { id: saved.id };
      } catch (error) {
        if (error instanceof Error && error.message === "Skill not found")
          throw new ApiError(404, "skill_not_found", "That skill no longer exists");
        if (error instanceof ApiError) throw error;
        if (error instanceof DuplicateSkillError)
          throw new ApiError(409, "skill_name_taken", `A skill named "${error.existing.name}" already exists. Edit that skill instead, or choose another name.`);
        throw new ApiError(400, "skill_invalid", error instanceof Error ? error.message : "Invalid skill");
      }
    });
  deleteSkill = (id: string) =>
    serviceEffect(async () => {
      if (!(await this.library().deleteLibrarySkill(id)))
        throw new ApiError(404, "skill_not_found", "That skill no longer exists");
      return { deleted: true };
    });
}
