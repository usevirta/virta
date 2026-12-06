import { fireChange, fireInput } from "../events";
import type { ActionOptions } from "../events";

export interface AssetSource {
  /** Where the asset can be fetched from the page (signed render-origin URL, data or blob URL). */
  url: string;
  /** File name the page sees; defaults to the asset id. */
  name?: string;
}

export interface UploadOptions {
  /** Maps an asset id to its URL and name; provided by the host. */
  resolveAsset?: (assetId: string) => AssetSource | Promise<AssetSource>;
  /** Fetches an asset URL; defaults to the global `fetch`. */
  fetchAsset?: (url: string) => Promise<Response>;
}

/**
 * Puts the assets on a file input as a user picking them would: builds `File` objects from the
 * asset bytes, sets them through a `DataTransfer` and fires input and change. Files carry a fixed
 * `lastModified` so replays stay identical. Several files need a `multiple` input; disabled
 * inputs are refused.
 */
export async function upload(
  element: Element,
  { assetIds }: ActionOptions<"upload">,
  { resolveAsset, fetchAsset = (url) => fetch(url) }: UploadOptions = {},
): Promise<void> {
  const input = element as HTMLInputElement;
  if (element.localName !== "input" || input.type !== "file")
    throw new Error(`upload: <${element.localName}> is not a file input`);
  if (input.matches(":disabled")) throw new Error("upload: the input is disabled");
  if (assetIds.length > 1 && !input.multiple)
    throw new Error("upload: the input takes a single file");
  if (!resolveAsset) throw new Error("upload: no asset resolver");

  const files = await Promise.all(
    assetIds.map(async (assetId) => {
      const { url, name } = await resolveAsset(assetId);
      const response = await fetchAsset(url);
      if (!response.ok) throw new Error(`upload: asset ${assetId} answered ${response.status}`);
      const blob = await response.blob();
      return new File([blob], name ?? assetId, { type: blob.type, lastModified: 0 });
    }),
  );
  const transfer = new DataTransfer();
  for (const file of files) transfer.items.add(file);
  input.files = transfer.files;
  fireInput(input);
  fireChange(input);
}
