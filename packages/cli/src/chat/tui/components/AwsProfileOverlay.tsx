import { Box, Text, useInput } from "ink";
import { useRef, useState } from "react";
import type { WithTheme } from "../types.js";
import { sanitizeStrayPromptText } from "../terminal-input.js";
import { truncateText } from "../../utils.js";
import { boundedOverlayWidth } from "./overlay-width.js";

export interface AwsProfileOverlayProps extends WithTheme {
  readonly onSubmit: (profile: string) => void;
  readonly onCancel?: () => void;
  readonly columns?: number;
}

export function awsProfileInputText(ch: string): string | undefined {
  const text = sanitizeStrayPromptText(ch)?.replace(/[\r\n\t]/g, "");
  return text !== undefined && text.length > 0 && /^[\x21-\x7e]+$/.test(text) ? text : undefined;
}

export function AwsProfileOverlay({ theme, onSubmit, onCancel, columns }: AwsProfileOverlayProps) {
  const [profile, setProfile] = useState("");
  const profileRef = useRef("");
  const width = boundedOverlayWidth(columns, 90);
  const contentWidth = width === undefined ? undefined : Math.max(8, width - 4);
  const clip = (text: string): string => contentWidth === undefined ? text : truncateText(text, contentWidth);
  useInput((ch, key) => {
    if (key.escape || (key.ctrl === true && ch === "c")) { onCancel?.(); return; }
    if (key.return) {
      if (profileRef.current.trim().length > 0) onSubmit(profileRef.current.trim());
      return;
    }
    if (key.backspace || key.delete) {
      profileRef.current = profileRef.current.slice(0, -1);
      setProfile(profileRef.current);
      return;
    }
    if (!key.ctrl && !key.meta) {
      const text = awsProfileInputText(ch);
      if (text !== undefined) {
        profileRef.current += text;
        setProfile(profileRef.current);
      }
    }
  });
  return (
    <Box borderStyle="round" borderColor={theme.glow} backgroundColor={theme.panel} flexDirection="column" paddingX={1} {...(width !== undefined ? { width } : {})}>
      <Text bold color={theme.accent} wrap="truncate-end">{clip("Amazon Bedrock")}</Text>
      <Box marginTop={1} flexDirection="column">
        <Text color={theme.muted} wrap="truncate-end">{clip("AWS profile / SSO")}</Text>
        <Text color={theme.dim} wrap="truncate-end">{clip("The AWS CLI handles SSO, assumed roles, and credential_process refresh.")}</Text>
      </Box>
      <Box marginTop={1}>
        <Text color={theme.muted}>profile: </Text>
        <Text color={profile.length > 0 ? theme.text : theme.dim}>{profile.length > 0 ? profile : "(for example, work)"}</Text>
        <Text color={theme.accent}>▍</Text>
      </Box>
      <Box marginTop={1}>
        <Text color={theme.dim} wrap="truncate-end">{clip("enter save · esc or ctrl-c cancel · stored locally, secrets stay with AWS CLI")}</Text>
      </Box>
    </Box>
  );
}
