import { Box, Text, useInput } from "ink";
import { useRef, useState } from "react";
import type { WithTheme } from "../types.js";
import { secretInputText } from "./ApiKeyOverlay.js";
import { truncateText } from "../../utils.js";
import { boundedOverlayWidth } from "./overlay-width.js";

export interface OAuthCodePasteOverlayProps extends WithTheme {
  readonly question?: string;
  readonly onSubmit: (value: string) => void;
  readonly onCancel?: () => void;
  readonly columns?: number;
}

/** Securely collect an OAuth code or final redirect URL without echoing either value. */
export function OAuthCodePasteOverlay({
  theme,
  question,
  onSubmit,
  onCancel,
  columns,
}: OAuthCodePasteOverlayProps) {
  const [value, setValue] = useState("");
  const valueRef = useRef("");
  const setValueSafely = (next: string): void => {
    valueRef.current = next;
    setValue(next);
  };
  useInput((ch, key) => {
    if (key.escape || (key.ctrl === true && ch === "c")) {
      onCancel?.();
      return;
    }
    if (key.return) {
      if (valueRef.current.trim().length > 0) onSubmit(valueRef.current.trim());
      return;
    }
    if (key.backspace || key.delete) {
      setValueSafely(valueRef.current.slice(0, -1));
      return;
    }
    if (!key.ctrl && !key.meta) {
      const text = secretInputText(ch);
      if (text !== undefined) setValueSafely(valueRef.current + text);
    }
  });
  const masked = value.length > 0 ? "•".repeat(Math.min(value.length, 40)) : "";
  const width = boundedOverlayWidth(columns, 114);
  const contentWidth = width === undefined ? undefined : Math.max(8, width - 4);
  const clip = (text: string): string =>
    contentWidth === undefined ? text : truncateText(text, contentWidth);
  return (
    <Box
      borderStyle="round"
      borderColor={theme.glow}
      backgroundColor={theme.panel}
      flexDirection="column"
      paddingX={1}
      {...(width !== undefined ? { width } : {})}
    >
      <Text bold color={theme.accent} wrap="truncate-end">
        {clip("finish sign-in")}
      </Text>
      {question !== undefined ? (
        <Text color={theme.muted} wrap="truncate-end">
          {clip(question)}
        </Text>
      ) : null}
      <Box marginTop={1}>
        <Text color={theme.muted}>{"code or URL: "}</Text>
        <Text color={masked.length > 0 ? theme.text : theme.dim}>
          {masked.length > 0 ? masked : "(paste the code or final redirect URL)"}
        </Text>
        <Text color={theme.accent}>{"▍"}</Text>
      </Box>
      <Box marginTop={1}>
        <Text color={theme.dim} wrap="truncate-end">
          {clip("paste the code or final URL from another browser · Enter submit · Esc cancel")}
        </Text>
      </Box>
    </Box>
  );
}
