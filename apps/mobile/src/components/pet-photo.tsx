import { useEffect, useState } from "react";
import { Image, View } from "react-native";
import { Hint } from "./ui";
import { identityHeaders, photoUrl, type RequestIdentity } from "../api";

/**
 * An animal's photograph, as the console's record page shows it.
 *
 * The bytes need the caller's credential — /api/photos/:id checks it on every
 * read, and refuses an archived animal's picture — so the request carries the
 * same headers as every other call rather than a public URL.
 *
 * ## Why the app fetches the bytes itself
 *
 * Handing the URL and an `Authorization` header to `<Image>` was the obvious
 * way, and on Android it does not work: the image loader sends the request
 * WITHOUT the header, the server answers 401, and every photograph showed
 * "could not be loaded" while the same request from `fetch` succeeded. That
 * was found on a Samsung Galaxy A53 with the request logged on both sides.
 *
 * So the photograph is fetched with the app's own `fetch` — the one path known
 * to carry the credential — and shown from memory as a data URI. Nothing is
 * written to disk: no image cache entry and no temporary file, so a
 * household's animal does not stay on the phone once the record is closed.
 */
export function PetPhoto({
  baseUrl,
  photoId,
  petName,
  identity,
}: {
  baseUrl: string;
  photoId: string;
  petName: string;
  identity: () => Promise<RequestIdentity>;
}) {
  const [uri, setUri] = useState<string | null>(null);
  /** Why it is not shown: no connection, or the server said no. */
  const [failed, setFailed] = useState<null | "offline" | "signed_out" | "refused" | "unreadable">(
    null,
  );

  useEffect(() => {
    let live = true;
    setUri(null);
    setFailed(null);
    void (async () => {
      try {
        const who = await identity();
        const response = await fetch(photoUrl(baseUrl, photoId), {
          headers: identityHeaders(who),
        });
        if (!response.ok) {
          if (live) setFailed(response.status === 401 ? "signed_out" : "refused");
          return;
        }
        const dataUri = await blobToDataUri(await response.blob());
        if (live) setUri(dataUri);
      } catch {
        if (live) setFailed("offline");
      }
    })();
    return () => {
      live = false;
    };
  }, [baseUrl, identity, photoId]);

  if (failed === "offline")
    return <Hint>The photograph could not be loaded. It loads when there is a signal.</Hint>;
  if (failed === "signed_out") return <Hint>Sign in again to see this photograph.</Hint>;
  if (failed === "refused") return <Hint>This photograph is not available to this account.</Hint>;
  if (failed === "unreadable") return <Hint>This photograph could not be shown.</Hint>;
  if (!uri) return null;

  return (
    <View style={{ borderRadius: 12, overflow: "hidden", marginTop: 8 }}>
      <Image
        accessibilityLabel={`${petName}, photographed for identification`}
        source={{ uri }}
        style={{ width: "100%", aspectRatio: 4 / 3 }}
        resizeMode="cover"
        onError={() => setFailed("unreadable")}
      />
    </View>
  );
}

/** A Blob as a `data:` URI, in memory. */
function blobToDataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("unreadable photo"));
    reader.readAsDataURL(blob);
  });
}
