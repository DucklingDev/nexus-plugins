import type { ComposerDraft } from "../models/moment";

export interface NexusInboxSettings {
  momentsFolder: string;
  attachmentsFolder: string;
  maxImagesPerMoment: number;
  compressImages: boolean;
  imageMaxDimension: number;
  imageQuality: number;
  enableReverseGeocode: boolean;
  timeFormat: "24h" | "12h";
  displayName: string;
  signature: string;
  coverImagePath: string;
  avatarImagePath: string;
  hideRootFolderInExplorer: boolean;
  draft: ComposerDraft | null;
}

export const DEFAULT_SETTINGS: NexusInboxSettings = {
  momentsFolder: "Nexus/Inbox/Moments",
  attachmentsFolder: "Nexus/Inbox/Attachments",
  maxImagesPerMoment: 9,
  compressImages: true,
  imageMaxDimension: 1920,
  imageQuality: 0.82,
  enableReverseGeocode: true,
  timeFormat: "24h",
  displayName: "",
  signature: "Your Life, Your Moments",
  coverImagePath: "",
  avatarImagePath: "",
  hideRootFolderInExplorer: true,
  draft: null
};
