"use client";

import { createContext, useContext, type ReactNode } from "react";
import { getOwnerAssetUrl } from "@/lib/assets/types";

export type AssetUrlResolver = (assetId: string) => string;

const AssetUrlContext = createContext<AssetUrlResolver>(getOwnerAssetUrl);

export function AssetUrlProvider({
  resolver,
  children,
}: {
  resolver: AssetUrlResolver;
  children: ReactNode;
}) {
  return (
    <AssetUrlContext.Provider value={resolver}>
      {children}
    </AssetUrlContext.Provider>
  );
}

export function useAssetUrlResolver(): AssetUrlResolver {
  return useContext(AssetUrlContext);
}
