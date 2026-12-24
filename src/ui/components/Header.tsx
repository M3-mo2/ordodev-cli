/** Single-line fixed header: brand, model, cwd, short session id, balance. */

import React from 'react';
import { Box, Text } from '../ink.js';
import { displayModel } from '../../core/modelLabel.js';
import { buildHeaderParts } from '../layout.js';
import { colorName, type Theme } from '../theme.js';

export interface HeaderProps {
  version: string;
  model: string;
  cwd: string;
  sessionId: string;
  balance: string;
  width: number;
  theme: Theme;
}

export function Header({ version, model, cwd, sessionId, balance, width, theme }: HeaderProps) {
  const { left, right } = buildHeaderParts({
    version,
    model: displayModel(model),
    cwd,
    sessionId,
    balance,
    width,
    ascii: theme.ascii,
  });
  return (
    <Box width={width} flexDirection="row" justifyContent="space-between">
      <Text dimColor>{left}</Text>
      <Text dimColor color={colorName(theme, 'cyan')}>
        {right}
      </Text>
    </Box>
  );
}
