import {
  blobSha, canonical, checkOwner, digest, errorMessage, ownerDirectory, readOwner, readWatermarks, withScratch,
  type Options, type Owner, type Watermark,
} from "./common";
import { fileChanges, fileSources, gitHubSources, prKey } from "./sources";
import { threadSources } from "./thread";

function collect(owner: Owner, previous: Watermark | undefined, now: number) {
  const { heads, pullRequests } = gitHubSources(owner, now);
  const files = fileSources(owner);
  const { thread, messages } = threadSources(owner, previous?.thread ?? []);
  const sources = { heads, pullRequests, files, thread };
  const candidateWatermark = { fingerprint: digest(canonical(sources)), ...sources };
  const oldPRs = new Map(previous?.pullRequests.map(pr => [prKey(pr), pr]));
  const newPRs = new Map(pullRequests.map(pr => [prKey(pr), pr]));
  const delta = {
    heads: [...new Set([...Object.keys(previous?.heads ?? {}), ...Object.keys(heads)])].flatMap(repository => {
      const before = previous?.heads[repository] ?? null;
      const after = heads[repository] ?? null;
      return before === after ? [] : [{ repository, before, after }];
    }),
    pullRequests: [...new Set([...oldPRs.keys(), ...newPRs.keys()])].flatMap(key => {
      const before = oldPRs.get(key) ?? null;
      const after = newPRs.get(key) ?? null;
      // Falling out of the 48-hour window says nothing new about a merge already seen.
      if (before?.state === "MERGED" && !after) return [];
      return canonical(before) === canonical(after) ? [] : [{ before, after }];
    }),
    files: fileChanges(files, previous?.files),
    messages,
  };
  return { candidateWatermark, delta };
}

export type PreparedOwner = ReturnType<typeof collect> & Pick<Owner, "slug" | "kind" | "file"> & {
  baseBlobSha: string;
  currentMd: string;
  priorFingerprint: string | null;
};

export function prepare(options: Options) {
  return withScratch(options, repo => collectOwners(options, repo));
}

function collectOwners(options: Options, repo: string) {
  const now = Date.now();
  const directory = ownerDirectory(repo);
  const watermarks = readWatermarks(options.watermarks);
  const changed: PreparedOwner[] = [];
  const skipped: string[] = [];
  const errors: { slug: string; type: "sourceError"; error: string }[] = [];
  for (const owner of options.owners) {
    const { slug, kind, file } = owner;
    try {
      checkOwner(owner, directory);
      const currentMd = readOwner(repo, owner);
      const previous = watermarks.get(slug);
      const state = collect(owner, previous, now);
      if (previous && Object.values(state.delta).every(entries => entries.length === 0)) {
        skipped.push(slug);
      } else {
        changed.push({
          slug, kind, file, baseBlobSha: blobSha(repo, owner), currentMd,
          priorFingerprint: previous?.fingerprint ?? null, ...state,
        });
      }
    } catch (error) {
      errors.push({ slug, type: "sourceError", error: errorMessage(error) });
    }
  }
  return { preparedAt: new Date(now).toISOString(), changed, skipped, errors };
}
