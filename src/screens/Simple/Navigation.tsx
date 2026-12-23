import React from 'react';
import {StyleSheet, useWindowDimensions, View} from 'react-native';
import {
  createDrawerNavigator,
  type DrawerContentComponentProps,
} from '@react-navigation/drawer';
import {ROUTES} from '../../utils/navigationConstants';
import {SimpleChat} from './Chat';
import {SimpleDocumentReader} from './DocumentReader';
import {SimpleDocuments} from './Documents';
import {SimpleHistory} from './History';
import {SimpleModels} from './Models';
import {SimpleSettings} from './Settings';
import {useSimpleColors} from './theme';

const Drawer = createDrawerNavigator();
const renderHistory = (props: DrawerContentComponentProps) => (
  <SimpleHistory {...props} />
);

export function SimpleNavigation({
  testRunner,
}: {
  testRunner?: React.ComponentType;
}) {
  const {width} = useWindowDimensions();
  const c = useSimpleColors();
  const wide = width >= 1440;
  return (
    <View style={[styles.window, {backgroundColor: c.canvas}]}>
      <View style={styles.frame}>
        <Drawer.Navigator
          initialRouteName={ROUTES.CHAT}
          drawerContent={renderHistory}
          screenOptions={{
            headerShown: false,
            ...(wide && {
              drawerType: 'front' as const,
              overlayColor: 'transparent',
            }),
            drawerStyle: {
              width: wide ? 360 : Math.min(344, width * 0.88),
              backgroundColor: c.canvas,
            },
            sceneStyle: {backgroundColor: c.canvas},
          }}>
          <Drawer.Screen name={ROUTES.CHAT} component={SimpleChat} />
          <Drawer.Screen name={ROUTES.MODELS} component={SimpleModels} />
          <Drawer.Screen name={ROUTES.DOCUMENTS} component={SimpleDocuments} />
          <Drawer.Screen
            name={ROUTES.DOCUMENT}
            component={SimpleDocumentReader}
          />
          <Drawer.Screen name={ROUTES.SETTINGS} component={SimpleSettings} />
          {testRunner && (
            <Drawer.Screen
              name={ROUTES.BENCHMARK_RUNNER}
              component={testRunner}
            />
          )}
        </Drawer.Navigator>
      </View>
    </View>
  );
}

// Keep the open history panel next to the reading column on wide displays.
const styles = StyleSheet.create({
  window: {flex: 1, alignItems: 'center'},
  frame: {flex: 1, width: '100%', maxWidth: 1520},
});
