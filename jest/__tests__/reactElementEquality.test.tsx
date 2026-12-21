import React from 'react';
import {Text, View} from 'react-native';
import {NavigationContainer} from '@react-navigation/native';
import {render} from '@testing-library/react-native';

const Cell = ({value}: {value: number}) => (
  <View testID="cell">
    <Text>Context length</Text>
    <Text>{value}</Text>
  </View>
);

const renderCell = (value: number) =>
  render(
    <NavigationContainer>
      <Cell value={value} />
    </NavigationContainer>,
  );

describe('toEqual on React elements (#165)', () => {
  it('compares two renders of the same cell inside navigation without throwing', () => {
    const view = renderCell(8192);
    const renders = [view.getByTestId('cell').props.children];
    // Each re-render makes new elements owned by the other buffered fiber.
    for (let i = 0; i < 3; i++) {
      view.rerender(
        <NavigationContainer>
          <Cell value={8192} />
        </NavigationContainer>,
      );
      renders.push(view.getByTestId('cell').props.children);
    }

    for (const later of renders.slice(1)) {
      expect(later).not.toBe(renders[0]);
      expect(later).toEqual(renders[0]);
    }
  });

  it('never reads the owner, even one whose getters throw', () => {
    const throwingOwner = {
      get getKey(): never {
        throw new Error("Couldn't find a navigation context.");
      },
    };
    const a = {...(<Text>8,192</Text>), _owner: throwingOwner};
    const b = {...(<Text>8,192</Text>), _owner: {}};

    expect(a).toEqual(b);
  });

  it('still tells apart elements that render differently', () => {
    expect(<Text>8,192</Text>).not.toEqual(<Text>4,096</Text>);
    expect(<Text>8,192</Text>).not.toEqual(<View>8,192</View>);
    expect(<Text key="a">x</Text>).not.toEqual(<Text key="b">x</Text>);
    expect(<Text>8,192</Text>).not.toEqual('8,192');
  });
});
