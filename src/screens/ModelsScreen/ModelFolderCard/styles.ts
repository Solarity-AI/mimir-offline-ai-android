import {StyleSheet} from 'react-native';
import {Theme} from '../../../utils';

export const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      marginHorizontal: 16,
      marginTop: 12,
      marginBottom: 8,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: theme.colors.outline,
      backgroundColor: theme.colors.surface,
      overflow: 'hidden',
    },
    accordion: {
      backgroundColor: theme.colors.surface,
    },
    title: {
      fontSize: 14,
      color: theme.colors.secondary,
    },
    description: {
      fontSize: 12,
      color: theme.colors.onSurfaceVariant,
    },
    body: {
      paddingHorizontal: 16,
      paddingBottom: 16,
      gap: 8,
    },
    location: {
      fontSize: 13,
      color: theme.colors.onSurface,
    },
    hint: {
      fontSize: 12,
      lineHeight: 18,
      color: theme.colors.onSurfaceVariant,
    },
    status: {
      fontSize: 12,
      color: theme.colors.primary,
    },
    flaggedTitle: {
      marginTop: 4,
      fontSize: 13,
      color: theme.colors.error,
    },
    flaggedItem: {
      fontSize: 12,
      color: theme.colors.onSurfaceVariant,
    },
    buttons: {
      flexDirection: 'row',
      gap: 8,
      marginTop: 8,
    },
  });
