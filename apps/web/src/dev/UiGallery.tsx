import { useState, type ReactNode } from "react";
import { useLocale } from "../i18n/hooks";
import {
  Avatar,
  AvatarStack,
  Badge,
  Button,
  Card,
  CardBody,
  CardFoot,
  CardHead,
  CardTitle,
  Checkbox,
  Chip,
  ColorInput,
  ContextMenu,
  Divider,
  Dot,
  Drawer,
  EmptyState,
  Field,
  Grid,
  GroupRow,
  ICON_NAMES,
  Icon,
  Input,
  Kbd,
  List,
  Menu,
  Modal,
  PageView,
  Popover,
  Prop,
  RadialMenu,
  Row,
  RowCaret,
  RowEnd,
  RowHover,
  RowLabel,
  RowMeta,
  Scroll,
  Search,
  Section,
  Segmented,
  Skeleton,
  Select,
  Spacer,
  Stack,
  Swatch,
  SwatchPicker,
  Tab,
  TabList,
  TabPanel,
  Table,
  Tabs,
  Text,
  Textarea,
  Toggle,
  ToolButton,
  Tooltip,
  useTheme,
  useToast,
  type MenuEntry,
} from "../ui";
import "./UiGallery.css";

const COLOR_TOKENS = [
  "canvas",
  "chrome",
  "raised",
  "sunken",
  "hover",
  "press",
  "line",
  "line-strong",
  "text",
  "muted",
  "faint",
  "accent",
  "accent-hover",
  "accent-soft",
  "accent-line",
  "flow",
  "flow-soft",
  "danger",
  "danger-soft",
  "warning",
  "warning-soft",
  "success",
  "success-soft",
  "rec",
  "grid-overlay",
  "c1",
  "c2",
  "c3",
  "agent",
];

const MENU_ITEMS: MenuEntry[] = [
  { heading: "Frame" },
  { label: "Edit page", icon: "code", shortcut: "Enter" },
  { label: "Duplicate", icon: "duplicate", shortcut: "Cmd D" },
  { label: "Show grid", icon: "layoutGrid", checked: true },
  {
    label: "Snapshot",
    icon: "record",
    items: [
      { label: "Record" },
      { label: "Add static state" },
      { label: "Repair", disabled: true },
    ],
  },
  { separator: true },
  { label: "Delete", icon: "trash", shortcut: "Del", danger: true },
];

const RADIAL_ITEMS = [
  { label: "Edit", icon: "code" },
  { label: "Comment", icon: "comment" },
  { label: "Duplicate", icon: "duplicate" },
  { label: "Link", icon: "flow" },
  { label: "Lock", icon: "lock" },
  { label: "Delete", icon: "trash", danger: true },
  { label: "", more: true },
] as const;

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="ui-gallery__block" data-gallery-block={title}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function Wrap({ children }: { children: ReactNode }) {
  return <div className="ui-gallery__wrap">{children}</div>;
}

const noop = () => {};

function Showcase() {
  const [seg, setSeg] = useState("web");
  const [segIcons, setSegIcons] = useState("left");
  const [tab, setTab] = useState("design");
  const [tool, setTool] = useState("select");
  const [stage, setStage] = useState<HTMLElement | null>(null);
  const [drawerStage, setDrawerStage] = useState<HTMLElement | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pageOpen, setPageOpen] = useState(false);
  const [radial, setRadial] = useState<{ x: number; y: number } | null>(null);
  const [openRows, setOpenRows] = useState(true);
  const toast = useToast();

  return (
    <>
      <Block title="Color tokens">
        <div className="ui-gallery__swatches">
          {COLOR_TOKENS.map((name) => (
            <div key={name} className="ui-gallery__token">
              <span style={{ background: `var(--${name})` }} />
              <span>{name}</span>
            </div>
          ))}
        </div>
      </Block>

      <Block title="Typography">
        <div className="ui-gallery__panel">
          <Stack>
            <Text as="p" variant="display">
              Display title
            </Text>
            <Text as="h1" variant="h1">
              Page heading
            </Text>
            <Text as="h2" variant="h2">
              Modal heading
            </Text>
            <Text variant="title">Card title</Text>
            <Text>Body text at 13px with the base line height.</Text>
            <Text variant="label">Label text</Text>
            <Text variant="micro">Micro text</Text>
            <Text tone="muted">Muted text</Text>
            <Text tone="faint">Faint text</Text>
            <Text variant="num">1,234.56 tabular numbers</Text>
            <Text variant="mono">const vid = &quot;a1b2&quot;;</Text>
            <div style={{ width: 160 }}>
              <Text ellipsis as="div">
                A very long single line that gets an ellipsis
              </Text>
            </div>
          </Stack>
        </div>
      </Block>

      <Block title="Buttons">
        <div className="ui-gallery__panel">
          <Stack>
            <Wrap>
              <Button>Default</Button>
              <Button variant="primary">Primary</Button>
              <Button variant="soft">Soft</Button>
              <Button variant="ghost">Ghost</Button>
              <Button variant="danger">Danger</Button>
              <Button variant="flow">Flow</Button>
              <Button variant="rec">
                <Icon name="record" />
                Record
              </Button>
            </Wrap>
            <Wrap>
              <Button size="sm">Small</Button>
              <Button size="sm" variant="primary">
                Small primary
              </Button>
              <Button active>Active</Button>
              <Button disabled>Disabled</Button>
              <Button variant="primary" disabled>
                Disabled
              </Button>
              <Button icon aria-label="Add" tip="Add" kbd="A">
                <Icon name="plus" />
              </Button>
              <Button icon size="sm" variant="ghost" aria-label="More">
                <Icon name="more" />
              </Button>
              <Button variant="primary">
                <Icon name="share" />
                Share
              </Button>
            </Wrap>
            <Button block variant="soft">
              Block button
            </Button>
          </Stack>
        </div>
      </Block>

      <Block title="Tool buttons">
        <div className="ui-gallery__panel">
          <Stack>
            <Wrap>
              {(
                [
                  ["select", "select", "V"],
                  ["hand", "hand", "H"],
                  ["frame", "frame", "F"],
                  ["rect", "rect", "R"],
                  ["text", "text", "T"],
                ] as const
              ).map(([id, icon, kbd]) => (
                <ToolButton
                  key={id}
                  icon={icon}
                  label={id}
                  kbd={kbd}
                  active={tool === id}
                  caret={id === "rect"}
                  onClick={() => {
                    setTool(id);
                  }}
                />
              ))}
              <ToolButton icon="comment" label="comment" disabled />
            </Wrap>
            <Wrap>
              <ToolButton dock icon="select" label="select dock" active />
              <ToolButton dock icon="hand" label="hand dock" />
              <ToolButton dock tone="flow" icon="flow" label="flow dock" active />
            </Wrap>
          </Stack>
        </div>
      </Block>

      <Block title="Inputs">
        <div className="ui-gallery__panel">
          <Stack>
            <Input placeholder="Placeholder" aria-label="Text" />
            <Input defaultValue="With a value" aria-label="Value" />
            <Input defaultValue="Invalid value" aria-invalid="true" aria-label="Invalid" />
            <Input disabled defaultValue="Disabled" aria-label="Disabled" />
            <Input size="sm" defaultValue="Small" aria-label="Small" />
            <Select aria-label="Select" defaultValue="b">
              <option value="a">Option A</option>
              <option value="b">Option B</option>
            </Select>
            <Select size="sm" aria-label="Small select">
              <option>Small select</option>
            </Select>
            <Textarea aria-label="Textarea" placeholder="Textarea" />
            <Search label="Search" placeholder="Search" />
            <Grid columns={2}>
              <Field pre="W" post="px" defaultValue="320" aria-label="Width" />
              <Field pre="H" post="px" defaultValue="auto" aria-label="Height" />
              <Field pre={<Icon name="radius" />} defaultValue="12" aria-label="Radius" bound />
              <Field pre="X" defaultValue="-48" aria-label="X" />
            </Grid>
            <ColorInput
              label="Fill"
              aria-label="Fill"
              pickerLabel="Pick fill color"
              swatch="#8C78FF"
              defaultValue="#8C78FF"
              unboundTip="Not bound to a variable"
              onPick={() => undefined}
            />
            <ColorInput
              label="Border"
              aria-label="Border"
              pickerLabel="Pick border color"
              swatch="#1B1A22"
              defaultValue="color/gray/900"
              bound
              onPick={() => undefined}
            />
          </Stack>
        </div>
      </Block>

      <Block title="Toggle, checkbox, segmented, tabs">
        <div className="ui-gallery__panel">
          <Stack>
            <Wrap>
              <Toggle label="Off" />
              <Toggle label="On" defaultChecked />
              <Toggle label="Disabled" disabled />
              <Checkbox>Unchecked</Checkbox>
              <Checkbox defaultChecked>Checked</Checkbox>
              <Checkbox disabled>Disabled</Checkbox>
            </Wrap>
            <Segmented
              aria-label="Viewport"
              value={seg}
              onValueChange={setSeg}
              options={[
                { value: "web", label: "Web" },
                { value: "tablet", label: "Tablet" },
                { value: "mobile", label: "Mobile" },
              ]}
            />
            <Segmented
              aria-label="Alignment"
              value={segIcons}
              onValueChange={setSegIcons}
              options={[
                { value: "left", label: "Left", icon: "alignLeft", iconOnly: true },
                { value: "center", label: "Center", icon: "alignCenter", iconOnly: true },
                { value: "right", label: "Right", icon: "alignRight", iconOnly: true },
              ]}
            />
            <Segmented
              aria-label="Theme"
              block
              value="light"
              onValueChange={noop}
              options={[
                { value: "light", label: "Light", icon: "sun" },
                { value: "dark", label: "Dark", icon: "moon" },
              ]}
            />
            <Tabs value={tab} onValueChange={setTab}>
              <TabList aria-label="Inspector">
                <Tab value="design">Design</Tab>
                <Tab value="prototype">Prototype</Tab>
                <Tab value="code" count={3}>
                  Code
                </Tab>
              </TabList>
              <TabPanel value="design">
                <Text tone="muted">Design panel</Text>
              </TabPanel>
              <TabPanel value="prototype">
                <Text tone="muted">Prototype panel</Text>
              </TabPanel>
              <TabPanel value="code">
                <Text tone="muted">Code panel</Text>
              </TabPanel>
            </Tabs>
          </Stack>
        </div>
      </Block>

      <Block title="Card, list and rows">
        <Grid columns={2}>
          <Card>
            <CardHead>
              <CardTitle>Card title</CardTitle>
              <Spacer />
              <Badge tone="success">
                <Icon name="check" />
                Ready
              </Badge>
            </CardHead>
            <CardBody>
              <Text tone="muted">Card body text with the base density.</Text>
            </CardBody>
            <CardFoot>
              <Button size="sm" variant="ghost">
                Cancel
              </Button>
              <Button size="sm" variant="primary">
                Save
              </Button>
            </CardFoot>
          </Card>
          <Card float>
            <CardHead>
              <CardTitle>Floating card</CardTitle>
            </CardHead>
            <CardBody>
              <Text tone="muted">Shadow instead of a border.</Text>
            </CardBody>
          </Card>
        </Grid>
        <div className="ui-gallery__panel" style={{ marginTop: 8, padding: "8px 0" }}>
          <List>
            <Row icon="board">
              <RowLabel>Checkout flow</RowLabel>
              <RowMeta>12 frames</RowMeta>
            </Row>
            <Row icon="frame" active>
              <RowLabel>Cart (selected)</RowLabel>
              <RowEnd>
                <RowHover>
                  <Icon name="eye" />
                  <Icon name="lock" />
                </RowHover>
              </RowEnd>
            </Row>
            <Row
              as="button"
              icon="folder"
              onClick={() => {
                setOpenRows(!openRows);
              }}
              aria-expanded={openRows}
            >
              <RowCaret open={openRows} />
              <RowLabel>Collapsible group</RowLabel>
              <RowMeta>3</RowMeta>
            </Row>
            <Row tall icon="comment">
              <RowLabel>
                <Text as="div">Tall row with two lines</Text>
                <Text as="div" variant="micro">
                  Secondary line explains the row
                </Text>
              </RowLabel>
            </Row>
          </List>
        </div>
      </Block>

      <Block title="Badges, chips, dots, swatches, kbd">
        <div className="ui-gallery__panel">
          <Stack>
            <Wrap>
              <Badge>Neutral</Badge>
              <Badge tone="accent">Accent</Badge>
              <Badge tone="flow">Flow</Badge>
              <Badge tone="danger">
                <Icon name="error" />
                Danger
              </Badge>
              <Badge tone="warning">
                <Icon name="warning" />
                Warning
              </Badge>
              <Badge tone="success">
                <Icon name="check" />
                Success
              </Badge>
              <Badge tone="agent">Agent</Badge>
              <Badge tone="solid">Solid</Badge>
              <Badge count>4</Badge>
            </Wrap>
            <Wrap>
              <Chip>Plain chip</Chip>
              <Chip>
                <Icon name="globe" />
                With icon
              </Chip>
              <Dot style={{ color: "var(--success)" }} />
              <Dot style={{ color: "var(--warning)" }} />
              <Dot style={{ color: "var(--danger)" }} />
              <Dot style={{ color: "var(--rec)" }} />
              <Swatch color="var(--accent)" />
              <Swatch color="var(--sticky-yellow)" />
              <Swatch color="var(--raised)" />
              <Kbd>Cmd</Kbd>
              <Kbd>K</Kbd>
              <Kbd>Shift</Kbd>
              <Skeleton label="Loading" style={{ width: 120, height: 32 }} />
            </Wrap>
            <Wrap>
              <SwatchPicker
                aria-label="Sticky color"
                value="yellow"
                onValueChange={() => undefined}
                options={["yellow", "pink", "green", "blue", "violet"].map((color) => ({
                  value: color,
                  color: `var(--sticky-${color})`,
                  label: color,
                }))}
              />
              <SwatchPicker
                aria-label="Disabled"
                value="pink"
                disabled
                onValueChange={() => undefined}
                options={[
                  { value: "pink", color: "var(--sticky-pink)", label: "pink" },
                  { value: "blue", color: "var(--sticky-blue)", label: "blue" },
                ]}
              />
            </Wrap>
          </Stack>
        </div>
      </Block>

      <Block title="Avatars">
        <div className="ui-gallery__panel">
          <Stack>
            <AvatarStack aria-label="People">
              <Avatar name="Maya Chen" initials="MC" color="c1" />
              <Avatar name="Noa Levi" initials="NL" color="c2" />
              <Avatar name="Theo Brandt" initials="TB" color="c3" />
              <Avatar name="Build agent" agent />
            </AvatarStack>
            <Wrap>
              <Avatar name="Small" initials="SM" color="me" size="sm" />
              <Avatar name="Medium" initials="MD" color="c1" />
              <Avatar name="Large" initials="LG" color="c2" size="lg" />
              <Avatar name="Following" initials="FO" color="c3" following />
              <Avatar name="Agent small" agent size="sm" />
              <Avatar name="Agent large" agent size="lg" />
            </Wrap>
          </Stack>
        </div>
      </Block>

      <Block title="Table">
        <div className="ui-gallery__panel" style={{ padding: 0 }}>
          <Table>
            <thead>
              <tr>
                <th>Token</th>
                <th>Value</th>
                <th>Type</th>
              </tr>
            </thead>
            <tbody>
              <GroupRow span={3}>Colors</GroupRow>
              <tr>
                <td>accent</td>
                <td className="v-mono">#5B3DF5</td>
                <td>
                  <Badge>color</Badge>
                </td>
              </tr>
              <tr>
                <td>surface</td>
                <td className="v-mono">#FFFFFF</td>
                <td>
                  <Badge>color</Badge>
                </td>
              </tr>
              <GroupRow span={3}>Spacing</GroupRow>
              <tr>
                <td>gap</td>
                <td className="v-mono">12</td>
                <td>
                  <Badge>number</Badge>
                </td>
              </tr>
            </tbody>
          </Table>
        </div>
      </Block>

      <Block title="Section and prop">
        <div className="ui-gallery__panel" style={{ padding: 0 }}>
          <Section
            title="Layout"
            actions={
              <Button icon size="sm" variant="ghost" aria-label="Add layout">
                <Icon name="plus" />
              </Button>
            }
          >
            <Prop label="Width">
              <Field pre="W" post="px" defaultValue="320" aria-label="Width value" />
            </Prop>
            <Prop label="Direction">
              <Segmented
                aria-label="Direction"
                value="row"
                onValueChange={noop}
                options={[
                  { value: "row", label: "Row", icon: "layoutRow", iconOnly: true },
                  { value: "col", label: "Column", icon: "layoutCol", iconOnly: true },
                ]}
              />
            </Prop>
          </Section>
          <Section title="Appearance">
            <Prop label="Opacity">
              <Field
                pre={<Icon name="opacity" />}
                post="%"
                defaultValue="100"
                aria-label="Opacity"
              />
            </Prop>
          </Section>
        </div>
      </Block>

      <Block title="Empty state">
        <div className="ui-gallery__panel">
          <EmptyState
            icon="board"
            title="No boards yet"
            action={<Button variant="primary">Create board</Button>}
          >
            Create a board to start designing.
          </EmptyState>
        </div>
      </Block>

      <Block title="Tooltip">
        <div className="ui-gallery__stage" ref={setStage} style={{ height: 120 }}>
          <div style={{ padding: "52px 24px" }}>
            <Tooltip open content="Select" kbd="V" container={stage} placement="bottom">
              <Button icon variant="ghost" aria-label="Tooltip target">
                <Icon name="select" />
              </Button>
            </Tooltip>
          </div>
        </div>
      </Block>

      <Block title="Popover and menu">
        <div className="ui-gallery__stage ui-gallery__stage--tall" ref={setDrawerStage}>
          <div className="ui-gallery__wrap" style={{ padding: 16, alignItems: "flex-start" }}>
            <Popover
              open
              onOpenChange={noop}
              title="Popover title"
              container={drawerStage}
              placement="bottom-start"
              trigger={<Button>Popover</Button>}
            >
              <Text tone="muted">Floating card anchored to its trigger.</Text>
            </Popover>
            <Menu
              open
              onOpenChange={noop}
              container={drawerStage}
              aria-label="Frame menu"
              placement="bottom-start"
              items={MENU_ITEMS}
              trigger={<Button style={{ marginLeft: 220 }}>Menu</Button>}
            />
          </div>
        </div>
        <div style={{ marginTop: 8 }} className="ui-gallery__wrap">
          <Menu
            aria-label="Frame menu"
            items={MENU_ITEMS}
            trigger={
              <Button icon aria-label="Open menu">
                <Icon name="more" />
              </Button>
            }
          />
          <Popover title="Popover title" trigger={<Button>Open popover</Button>}>
            <Text tone="muted">Floating card anchored to its trigger.</Text>
          </Popover>
          <ContextMenu items={MENU_ITEMS} aria-label="Frame menu">
            <div className="ui-gallery__context" style={{ flex: 1 }}>
              Right click here
            </div>
          </ContextMenu>
        </div>
      </Block>

      <Block title="Radial menu">
        <div
          className="ui-gallery__stage ui-gallery__stage--tall"
          onContextMenu={(event) => {
            event.preventDefault();
            setRadial({ x: event.clientX, y: event.clientY });
          }}
        >
          <Stack style={{ padding: 16 }}>
            <Text tone="muted">Right click in this area (Focus mode menu).</Text>
            <div>
              <Button
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  setRadial({ x: rect.left + rect.width / 2, y: rect.bottom + 140 });
                }}
              >
                Open radial menu
              </Button>
            </div>
          </Stack>
        </div>
        <RadialMenu
          open={radial !== null}
          onOpenChange={(open) => {
            if (!open) setRadial(null);
          }}
          x={radial?.x ?? 0}
          y={radial?.y ?? 0}
          items={RADIAL_ITEMS}
          moreItems={MENU_ITEMS}
          aria-label="Frame actions"
        />
      </Block>

      <Block title="Modal, drawer, page, toast">
        <Stack>
          <div className="ui-gallery__static">
            <div className="v-modal v-modal--sm" role="presentation">
              <div className="v-modal__head">
                <div>
                  <h2 className="v-modal__title">Rename board</h2>
                  <p className="v-modal__sub">Visible to everyone in the project.</p>
                </div>
                <Button icon variant="ghost" size="sm" aria-label="Close preview" tabIndex={-1}>
                  <Icon name="close" />
                </Button>
              </div>
              <div className="v-modal__body">
                <Input aria-label="Name" defaultValue="Checkout flow" />
              </div>
              <div className="v-modal__foot">
                <Button variant="ghost">Cancel</Button>
                <Button variant="primary">Rename</Button>
              </div>
            </div>
          </div>
          <div className="ui-gallery__static">
            <div className="v-toast" role="presentation">
              <Icon name="checkCircle" />
              <span>Board duplicated</span>
              <span className="v-toast__action">Undo</span>
            </div>
          </div>
          <Wrap>
            <Button
              onClick={() => {
                setModalOpen(true);
              }}
            >
              Open modal
            </Button>
            <Button
              onClick={() => {
                setDrawerOpen(true);
              }}
            >
              Open drawer
            </Button>
            <Button
              onClick={() => {
                setPageOpen(true);
              }}
            >
              Open page
            </Button>
            <Button
              onClick={() => {
                toast({
                  message: "Board duplicated",
                  icon: "checkCircle",
                  action: { label: "Undo", onClick: noop },
                });
              }}
            >
              Show toast
            </Button>
          </Wrap>
        </Stack>
        <Modal
          open={modalOpen}
          onOpenChange={setModalOpen}
          size="sm"
          title="Rename board"
          description="Visible to everyone in the project."
          footer={
            <>
              <Button
                variant="ghost"
                onClick={() => {
                  setModalOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button variant="primary">Rename</Button>
            </>
          }
        >
          <Input aria-label="Name" defaultValue="Checkout flow" />
          <Divider />
          <Popover title="Popover over a modal" trigger={<Button>Open popover</Button>}>
            <Text tone="muted">Esc closes this first.</Text>
          </Popover>
        </Modal>
        <Drawer open={drawerOpen} onOpenChange={setDrawerOpen} title="Comments" size="sm">
          <Stack style={{ padding: 16 }}>
            <Text tone="muted">Drawer content scrolls inside.</Text>
            <Scroll>
              <Textarea aria-label="Reply" placeholder="Reply" />
            </Scroll>
          </Stack>
        </Drawer>
        <PageView
          open={pageOpen}
          onOpenChange={setPageOpen}
          title="Library"
          backLabel="Back to board"
        >
          <EmptyState icon="library" title="Nothing here yet">
            Page view body.
          </EmptyState>
        </PageView>
      </Block>

      <Block title="Icons">
        <div className="ui-gallery__icons">
          {ICON_NAMES.map((name) => (
            <div key={name} className="ui-gallery__icon">
              <Icon name={name} />
              <span>{name}</span>
            </div>
          ))}
        </div>
      </Block>
    </>
  );
}

const THEME_OPTIONS = [
  { value: "light", label: "Light", icon: "sun" },
  { value: "dark", label: "Dark", icon: "moon" },
  { value: "system", label: "System", icon: "desktop" },
] as const;

/** Development-only gallery of the design system: every component, light and dark side by side. */
export default function UiGallery() {
  const { theme, setTheme } = useTheme();
  const { locale, setLocale } = useLocale();
  return (
    <div className="ui-gallery">
      <div className="ui-gallery__bar">
        <Text variant="h2">UI gallery</Text>
        <Spacer />
        <Segmented
          aria-label="Page theme"
          value={theme}
          onValueChange={(value) => {
            setTheme(value);
          }}
          options={THEME_OPTIONS}
        />
        <Segmented
          aria-label="Language"
          value={locale}
          onValueChange={(value) => {
            void setLocale(value);
          }}
          options={[
            { value: "en", label: "EN" },
            { value: "it", label: "IT" },
          ]}
        />
      </div>
      <div className="ui-gallery__panes">
        {(["light", "dark"] as const).map((scope) => (
          <div
            key={scope}
            className="ui-gallery__pane"
            data-theme-scope={scope}
            data-gallery-pane={scope}
          >
            <Text as="h1" variant="h1" className="ui-gallery__pane-title">
              {scope}
            </Text>
            <Showcase />
          </div>
        ))}
      </div>
    </div>
  );
}
