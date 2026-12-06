import { useMemo, useRef, useState } from 'react'
import { useAgentBridge } from '@avasapp/agent-bridge/nitro-ui'
import {
  LongPressGestureRecognizer,
  GestureRecognizerState,
  PanGestureRecognizer,
  ScrollView,
  ScrollViewContent,
  TapGestureRecognizer,
  Text,
  TextInput,
  useSafeAreaInsets,
  View,
  type ViewRef,
} from 'nitro-ui-renderer'

function useTap(onTap: () => void) {
  const latest = useRef(onTap)
  latest.current = onTap
  return useMemo(() => {
    const gesture = new TapGestureRecognizer()
    gesture.onTap = () => latest.current()
    return [gesture]
  }, [])
}

function Button({ title, onPress }: { title: string; onPress: () => void }) {
  const tap = useTap(onPress)
  return (
    <View style={{ background: 0x2563ebff, cornerRadius: 8 }} layout={{ padding: 12, marginTop: 8, alignItems: 'center' }} gestureRecognizers={tap}>
      <Text color={0xffffffff}>{title}</Text>
    </View>
  )
}

const field = { marginTop: 8, paddingHorizontal: 12 } as const
const box = { background: 0xf1f5f9ff, cornerRadius: 8 } as const

function Form() {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState('')
  return (
    <View layout={{ marginTop: 24 }}>
      <TextInput placeholder="Name" onTextChanged={({ text }) => setName(text)} style={box} layout={field} />
      <TextInput placeholder="Email" onTextChanged={({ text }) => setEmail(text)} style={box} layout={field} />
      <Button title="Submit" onPress={() => setSent(`${name} <${email}>`)} />
      <Text layout={{ marginTop: 8 }}>{sent === '' ? 'Not sent' : `Sent: ${sent}`}</Text>
    </View>
  )
}

function LongPressItem() {
  const [held, setHeld] = useState(0)
  const hold = useMemo(() => {
    const gesture = new LongPressGestureRecognizer()
    gesture.onLongPress = (recognizer) => {
      if (recognizer.state === GestureRecognizerState.Began) setHeld((n) => n + 1)
    }
    return [gesture]
  }, [])
  return (
    <View style={box} layout={{ padding: 16, marginTop: 24 }} gestureRecognizers={hold}>
      <Text>{`Hold me (held ${held})`}</Text>
    </View>
  )
}

function Draggable() {
  const area = useRef<ViewRef>(null)
  const start = useRef({ x: 0, y: 0 })
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const current = useRef(offset)
  current.current = offset
  const pan = useMemo(() => {
    const gesture = new PanGestureRecognizer()
    gesture.onPan = (recognizer) => {
      if (recognizer.state === GestureRecognizerState.Began) start.current = current.current
      if (area.current === null) return
      const moved = recognizer.translation(area.current)
      setOffset({ x: start.current.x + moved.x, y: start.current.y + moved.y })
    }
    return [gesture]
  }, [])
  return (
    <View ref={area} style={box} layout={{ height: 160, marginTop: 24 }}>
      <View
        style={{ background: 0xf97316ff, cornerRadius: 8, translateX: offset.x, translateY: offset.y }}
        layout={{ width: 120, height: 60, alignItems: 'center', justifyContent: 'center' }}
        gestureRecognizers={pan}
      >
        <Text>{`${Math.round(offset.x)}, ${Math.round(offset.y)}`}</Text>
      </View>
    </View>
  )
}

function Finish() {
  const [done, setDone] = useState(false)
  return <Button title={done ? 'Finished' : 'Finish'} onPress={() => setDone(true)} />
}

const rows = Array.from({ length: 40 }, (_, i) => `Row ${i + 1}`)

export function App() {
  const insets = useSafeAreaInsets()
  const [count, setCount] = useState(0)
  const [formKey, setFormKey] = useState(0)
  useAgentBridge({
    name: 'nitroui-example',
    tools: {
      'counter.set': {
        description: 'Sets the counter. Args: value (number).',
        run: (value: number) => {
          setCount(value)
          return { count: value }
        },
      },
      'form.reset': {
        description: 'Clears both form fields and the sent line.',
        run: () => {
          setFormKey((key) => key + 1)
          return { reset: true }
        },
      },
    },
  })
  return (
    <View layout={{ flex: 1, paddingTop: insets.top }}>
      <ScrollView>
        <ScrollViewContent layout={{ padding: 16 }}>
          <Text fontSize={24}>{`Count: ${count}`}</Text>
          <Button title="Increment" onPress={() => setCount(count + 1)} />
          <Form key={formKey} />
          <LongPressItem />
          <Draggable />
          <View layout={{ marginTop: 24 }}>
            {rows.map((row) => (
              <Text key={row} layout={{ paddingVertical: 14 }}>{row}</Text>
            ))}
          </View>
          <Finish />
        </ScrollViewContent>
      </ScrollView>
    </View>
  )
}
