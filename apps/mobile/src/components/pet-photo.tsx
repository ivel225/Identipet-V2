import { useEffect, useState } from "react";
import { Image, View } from "react-native";
import { Hint } from "./ui";
import { identityHeaders, photoUrl, type RequestIdentity } from "../api";

/**
 * An animal's photograph, as the console's record page shows it.
 *
 * The bytes need the caller's credential — /api/photos/:id checks it on every
 * read, and refuses an archived animal's picture — so the request carries the
 * same headers as every other call rather than a public URL. Nothing is
 * cached to disk: `cache: "reload"` keeps a household's animal out of the
 * phone's image cache once the record is closed.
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
  const [headers, setHeaders] = useState<Record<string, string> | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    void identity().then((who) => {
      if (live) setHeaders(identityHeaders(who));
    });
    return () => {
      live = false;
    };
  }, [identity, photoId]);

  if (failed)
    return <Hint>The photograph could not be loaded. It loads when there is a signal.</Hint>;
  if (!headers) return null;

  return (
    <View style={{ borderRadius: 12, overflow: "hidden", marginTop: 8 }}>
      <Image
        accessibilityLabel={`${petName}, photographed for identification`}
        source={{ uri: photoUrl(baseUrl, photoId), headers, cache: "reload" }}
        style={{ width: "100%", aspectRatio: 4 / 3 }}
        resizeMode="cover"
        onError={() => setFailed(true)}
      />
    </View>
  );
}
