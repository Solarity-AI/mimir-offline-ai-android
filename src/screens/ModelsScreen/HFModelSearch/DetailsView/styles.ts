import {StyleSheet} from 'react-native';

import {Theme} from '../../../../utils/types';

export const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    scrollView: {
      flex: 1,
      width: '100%',
      height: '100%',
      padding: 16,
    },
    scrollContent: {
      flexGrow: 1,
    },
    content: {
      flex: 1,
    },
    header: {
      paddingHorizontal: 16,
      paddingTop: 12,
      paddingBottom: 8,
    },
    list: {
      padding: 16,
      paddingTop: 0,
      paddingBottom: 100,
    },
    authorRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 6,
      gap: 8,
    },
    modelAuthor: {
      marginBottom: 0,
    },
    titleContainer: {
      marginBottom: 10,
    },
    modelTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
    },
    modelTitle: {
      fontWeight: 'bold',
    },
    modelStats: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 4,
      marginBottom: 12,
    },
    stat: {
      backgroundColor: 'transparent',
      // backgroundColor: theme.colors.surfaceVariant,
    },
    statText: {
      fontSize: 10,
      // color: theme.colors.onSurfaceVariant,
    },
    sectionHeaderRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: 8,
    },
    phoneMemoryLabel: {
      color: theme.colors.onSurfaceVariant,
    },
    sectionTitle: {
      fontSize: 18,
      fontWeight: 'bold',
      marginTop: 4,
      marginBottom: 8,
      color: theme.colors.onSurface,
    },
    sectionSubtitle: {
      fontSize: 16,
      fontWeight: '600',
      marginTop: 12,
      marginBottom: 4,
      color: theme.colors.onSurfaceVariant,
    },
    emptyModelsBox: {
      padding: 16,
      borderRadius: 12,
      backgroundColor: theme.colors.surfaceVariant,
      marginVertical: 8,
    },
    emptyModelsText: {
      color: theme.colors.onSurfaceVariant,
    },
    addonsSection: {
      marginTop: 16,
      padding: 12,
      borderRadius: 12,
      backgroundColor: theme.colors.surfaceVariant,
      gap: 6,
    },
    addonsTitle: {
      fontWeight: '600',
      color: theme.colors.onSurface,
    },
    addonsDescription: {
      color: theme.colors.onSurfaceVariant,
      marginBottom: 4,
    },
    addonRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      paddingVertical: 4,
      borderTopWidth: 1,
      borderTopColor: theme.colors.outlineVariant,
    },
    addonName: {
      flex: 1,
      color: theme.colors.onSurface,
    },
    addonMeta: {
      color: theme.colors.onSurfaceVariant,
    },
  });
