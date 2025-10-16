import {
  PanelExtensionContext,
  Topic,
  SettingsTreeAction,
  SettingsTreeNode,
  SettingsTreeNodes,
} from "@foxglove/extension";
import { set } from "lodash";
import nipplejs, { JoystickManagerOptions, Position } from "nipplejs";
import React, { useCallback, useLayoutEffect, useEffect, useState } from "react";
import ReactDOM from "react-dom";

import { useMountEffect } from "./hooks";
import { Vector3, geometry_msgs__TwistStamped } from "./types";

// 设置菜单
type Config = {
  topic: string;
  messageSchema: string | undefined;
  publishRate: number;
  maxLinearSpeed: number;
  maxAngularSpeed: number;
  frameId: string;
};

function buildSettingsTree(config: Config, topics: readonly Topic[]): SettingsTreeNodes {
  const general: SettingsTreeNode = {
    label: "General",
    fields: {
      topic: {
        label: "Topic",
        input: "autocomplete",
        value: config.topic,
        items: topics.map((t) => t.name),
        error: !topics.find(({ name }) => name === config.topic)
          ? "Topic does not exist"
          : undefined,
      },
      messageSchema: {
        input: "string",
        label: "Message Schema",
        value: config.messageSchema || "Not set",
        error: !config.messageSchema ? "Message schema not found" : 
               !config.messageSchema || ![
                 TWIST_SCHEMA_STAMPED_ROS_1,
                 TWIST_SCHEMA_STAMPED_ROS_2,
               ].includes(config.messageSchema) ? "Topic is not a TwistStamped message type" : undefined,
        readonly: true,
      },
      publishRate: { 
        label: "Publish rate", 
        input: "number", 
        value: config.publishRate,
        step: 1,
        min: 1,
        max: 100
      },
      maxLinearSpeed: { 
        label: "Max linear", 
        input: "number", 
        value: config.maxLinearSpeed,
        step: 0.01,
        min: 0,
        max: 10
      },
      maxAngularSpeed: { 
        label: "Max angular", 
        input: "number", 
        value: config.maxAngularSpeed,
        step: 0.01,
        min: 0,
        max: 10
      },
      frameId: {
        label: "Frame ID",
        input: "string",
        value: config.frameId,
        placeholder: "px4_body",
      },
    },
  };

  return { general };
}

// ros1
const TWIST_SCHEMA_STAMPED_ROS_1 = "geometry_msgs/TwistStamped";

// ros2
const TWIST_SCHEMA_STAMPED_ROS_2 = "geometry_msgs/msg/TwistStamped";

function VirtualJoystickPanel({ context }: { context: PanelExtensionContext }): JSX.Element {
  // 配置
  const [config, setConfig] = useState<Config>(() => {
    const partialConfig = context.initialState as Config;
    const { publishRate = 20, maxLinearSpeed = 0.2, maxAngularSpeed = 0.2, frameId = "px4_body", ...rest } = partialConfig;

    return {
      ...rest,
      publishRate,
      maxLinearSpeed,
      maxAngularSpeed,
      frameId,
    };
  });

  const [topics, setTopics] = useState<ReadonlyArray<Topic>>([]);
  const [currentTopic, setCurrentTopic] = useState<Topic | void>(() => {
    const initialState = context.initialState as Config;
    return initialState.topic && initialState.messageSchema
      ? {
        name: initialState.topic,
        schemaName: initialState.messageSchema,
        datatype: initialState.messageSchema,
      }
      : undefined;
  });
  const currentTopicRef = React.useRef<Topic | void>();
  currentTopicRef.current = currentTopic;

  const nextCmdPt = React.useRef<[number, number] | null>(null);
  const nextCmdIntervalId = React.useRef<ReturnType<typeof setInterval> | null>(null);
  
  // Second joystick for altitude and rotation control
  const nextCmdPt2 = React.useRef<[number, number] | null>(null);
  const nextCmdIntervalId2 = React.useRef<ReturnType<typeof setInterval> | null>(null);
  
  // Keyboard controls state
  const keyboardState = React.useRef({
    w: false, // forward
    s: false, // backward
    a: false, // left
    d: false, // right
    q: false, // up
    e: false, // down
    z: false, // yaw left
    c: false, // yaw right
  });

  // Timeout for stopping publishing
  const stopTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastInputTimeRef = React.useRef<number>(0);

  const [renderDone, setRenderDone] = useState<(() => void) | undefined>();
  const nippleManagerRef = React.useRef<nipplejs.JoystickManager | null>(null);
  const nippleManagerRef2 = React.useRef<nipplejs.JoystickManager | null>(null);

  const { saveState } = context;

  // 主题
  const [colorScheme, setColorScheme] = useState<"dark" | "light">("light");

  const advertiseTopic = useCallback(
    (topic: Topic) => {
      if (currentTopicRef.current?.name) {
        context.unadvertise?.(currentTopicRef.current?.name);
      }
      context.advertise?.(topic.name, topic?.schemaName);
    },
    [context],
  );

  useMountEffect(() => {
    if (currentTopic) {
      advertiseTopic(currentTopic);
    }

    // Clean up
    return () => {
      if (nextCmdIntervalId.current) {
        clearInterval(nextCmdIntervalId.current);
      }
      if (nextCmdIntervalId2.current) {
        clearInterval(nextCmdIntervalId2.current);
      }
    };
  });

  // 配置设置回调
  const settingsActionHandler = useCallback(
    (action: SettingsTreeAction) => {
      if (action.action !== "update") {
        return;
      }

      setConfig((previous) => {
        const newConfig = { ...previous };
        set(newConfig, action.payload.path.slice(1), action.payload.value);

        // Ensure numeric values are properly converted
        if (typeof newConfig.publishRate === 'string') {
          newConfig.publishRate = parseFloat(newConfig.publishRate) || 20;
        }
        if (typeof newConfig.maxLinearSpeed === 'string') {
          newConfig.maxLinearSpeed = parseFloat(newConfig.maxLinearSpeed) || 0.2;
        }
        if (typeof newConfig.maxAngularSpeed === 'string') {
          newConfig.maxAngularSpeed = parseFloat(newConfig.maxAngularSpeed) || 0.2;
        }

        if (newConfig.publishRate < 1) {
          newConfig.publishRate = 1;
        }
        if (newConfig.maxLinearSpeed < 0) {
          newConfig.maxLinearSpeed = 0;
        }
        if (newConfig.maxAngularSpeed < 0) {
          newConfig.maxAngularSpeed = 0;
        }

        // Find the topic and set its schema
        const newTopic = topics.find((topic) => topic.name === newConfig.topic);
        if (newTopic) {
          setCurrentTopic(newTopic);
          newConfig.messageSchema = newTopic.schemaName;
        } else {
          // If topic not found in filtered list, clear the schema
          setCurrentTopic(undefined);
          newConfig.messageSchema = undefined;
        }

        return newConfig;
      });
    },
    [topics],
  );

  const sendZeroCommand = React.useCallback(() => {
    const zeroMessage: geometry_msgs__TwistStamped = {
      header: {
        stamp: { sec: 0, nsec: 0 },
        frame_id: config.frameId || "px4_body",
      },
      twist: {
        linear: { x: 0, y: 0, z: 0 },
        angular: { x: 0, y: 0, z: 0 },
      },
    };
    if (currentTopicRef.current?.name) {
      context.publish?.(currentTopicRef.current.name, zeroMessage);
    }
  }, [config, context]);

  const cmdMove = React.useCallback(() => {
    // Get inputs from both joysticks
    const horizontalInput = nextCmdPt.current || [0, 0];
    const altitudeInput = nextCmdPt2.current || [0, 0];
    
    const [joystickForward, joystickLeft] = horizontalInput;
    const [joystickAltitude, joystickYaw] = altitudeInput;
    
    // Get keyboard inputs
    const keys = keyboardState.current;
    const keyboardForward = (keys.w ? 1 : 0) + (keys.s ? -1 : 0);
    const keyboardLeft = (keys.a ? 1 : 0) + (keys.d ? -1 : 0);
    const keyboardAltitude = (keys.q ? 1 : 0) + (keys.e ? -1 : 0);
    const keyboardYaw = (keys.z ? 1 : 0) + (keys.c ? -1 : 0);
    
    // Combine joystick and keyboard inputs (joystick takes priority)
    const forward = joystickForward !== 0 ? joystickForward : keyboardForward;
    const left = joystickLeft !== 0 ? joystickLeft : keyboardLeft;
    const altitude = joystickAltitude !== 0 ? joystickAltitude : keyboardAltitude;
    const yaw = joystickYaw !== 0 ? joystickYaw : keyboardYaw;
    
    const forwardSpeed = forward * config.maxLinearSpeed;
    const leftSpeed = left * config.maxLinearSpeed;
    const altitudeSpeed = altitude * config.maxLinearSpeed;
    const yawSpeed = yaw * config.maxAngularSpeed;

    // Apply PX4 body frame conversion only if frame_id is px4_body
    const isPx4Body = (config.frameId || "px4_body").toLowerCase() === "px4_body";
    
    const linearVec: Vector3 = {
      x: forwardSpeed,  // Forward/backward
      y: isPx4Body ? -leftSpeed : leftSpeed,    // Left/right (inverted for PX4 NED)
      z: isPx4Body ? -altitudeSpeed : altitudeSpeed, // Up/down (inverted for PX4 NED)
    };

    const angularVec: Vector3 = {
      x: 0, // Roll (not controlled)
      y: 0, // Pitch (not controlled)
      z: isPx4Body ? yawSpeed : -yawSpeed, // Yaw rotation (corrected for PX4 NED)
    };

    // Always use TwistStamped for better frame support
    const message: geometry_msgs__TwistStamped = {
      header: {
        stamp: { sec: 0, nsec: 0 },
        frame_id: config.frameId || "px4_body",
      },
      twist: {
        linear: linearVec,
        angular: angularVec,
      },
    };
    if (currentTopicRef.current?.name) {
      context.publish?.(currentTopicRef.current.name, message);
    }
  }, [config, context]);

  const initNipple = React.useCallback(() => {
    // Destroy any previous nipple elements
    if (nippleManagerRef.current) {
      nippleManagerRef.current.destroy();
    }
    if (nippleManagerRef2.current) {
      nippleManagerRef2.current.destroy();
    }
    
    let startPoint: Position;
    let startPoint2: Position;
    
    // First joystick - Horizontal movement (forward/back, left/right)
    const options: JoystickManagerOptions = {
      zone: document.getElementById("nipple_zone") as HTMLDivElement,
      color: colorScheme === "light" ? "black" : "white",
      size: 150,
      restOpacity: 0.8,
      mode: "static",
      dynamicPage: true,
      position: { left: "50%", top: "50%" },
    };
    nippleManagerRef.current = nipplejs.create(options);

    // Second joystick - Altitude and rotation
    const options2: JoystickManagerOptions = {
      zone: document.getElementById("nipple_zone2") as HTMLDivElement,
      color: colorScheme === "light" ? "blue" : "cyan",
      size: 150,
      restOpacity: 0.8,
      mode: "static",
      dynamicPage: true,
      position: { left: "50%", top: "50%" },
    };
    nippleManagerRef2.current = nipplejs.create(options2);

    // First joystick events - Horizontal movement
    nippleManagerRef.current.on("start", (_, data) => {
      startPoint = data.position;
      // cmdMove will handle starting the interval
    });
    nippleManagerRef.current.on("move", (_, data) => {
      const x = startPoint.x - data.position.x;
      const y = startPoint.y - data.position.y;
      // X = left/right movement
      const resultX = (x / 100) * 1.0;
      // Y = forward/back movement
      const resultY = (y / 100) * 1.0;
      nextCmdPt.current = [resultY, resultX];
    });
    nippleManagerRef.current.on("end", () => {
      nextCmdPt.current = null;
    });

    // Second joystick events - Altitude and rotation
    nippleManagerRef2.current.on("start", (_, data) => {
      startPoint2 = data.position;
      // cmdMove will handle starting the interval
    });
    nippleManagerRef2.current.on("move", (_, data) => {
      const x = startPoint2.x - data.position.x;
      const y = startPoint2.y - data.position.y;
      // X = yaw rotation
      const resultX = (x / 100) * 1.5707;
      // Y = altitude (up/down)
      const resultY = (y / 100) * 1.0;
      nextCmdPt2.current = [resultY, resultX];
    });
    nippleManagerRef2.current.on("end", () => {
      nextCmdPt2.current = null;
    });
  }, [colorScheme, cmdMove, config.publishRate]);

  useEffect(() => {
    initNipple();
  }, [initNipple]);

  // Keyboard event handlers
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (key in keyboardState.current) {
        keyboardState.current[key as keyof typeof keyboardState.current] = true;
        // cmdMove will handle starting the interval
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (key in keyboardState.current) {
        keyboardState.current[key as keyof typeof keyboardState.current] = false;
        // cmdMove will handle stopping the interval
      }
    };

    // Add event listeners
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('keyup', handleKeyUp);

    // Cleanup
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('keyup', handleKeyUp);
      if (nextCmdIntervalId.current) {
        clearInterval(nextCmdIntervalId.current);
        nextCmdIntervalId.current = null;
      }
    };
  }, [cmdMove, config.publishRate]);

  // Check for input and manage publishing
  useEffect(() => {
    const checkInterval = setInterval(() => {
      const horizontalInput = nextCmdPt.current || [0, 0];
      const altitudeInput = nextCmdPt2.current || [0, 0];
      const keys = keyboardState.current;
      
      const [joystickForward, joystickLeft] = horizontalInput;
      const [joystickAltitude, joystickYaw] = altitudeInput;
      
      const keyboardForward = (keys.w ? 1 : 0) + (keys.s ? -1 : 0);
      const keyboardLeft = (keys.a ? 1 : 0) + (keys.d ? -1 : 0);
      const keyboardAltitude = (keys.q ? 1 : 0) + (keys.e ? -1 : 0);
      const keyboardYaw = (keys.z ? 1 : 0) + (keys.c ? -1 : 0);
      
      const forward = joystickForward !== 0 ? joystickForward : keyboardForward;
      const left = joystickLeft !== 0 ? joystickLeft : keyboardLeft;
      const altitude = joystickAltitude !== 0 ? joystickAltitude : keyboardAltitude;
      const yaw = joystickYaw !== 0 ? joystickYaw : keyboardYaw;
      
      const hasInput = forward !== 0 || left !== 0 || altitude !== 0 || yaw !== 0;
      
      if (hasInput) {
        // Update last input time
        lastInputTimeRef.current = Date.now();
        
        // Clear any existing timeout
        if (stopTimeoutRef.current) {
          clearTimeout(stopTimeoutRef.current);
          stopTimeoutRef.current = null;
        }
        
        // Start publishing if not already
        if (!nextCmdIntervalId.current) {
          nextCmdIntervalId.current = setInterval(cmdMove, 1000 / config.publishRate);
        }
      } else if (nextCmdIntervalId.current) {
        // No input - check if we should stop
        const timeSinceLastInput = Date.now() - lastInputTimeRef.current;
        if (timeSinceLastInput > 200) {
          // Send zero command before stopping
          sendZeroCommand();
          
          // Stop publishing
          clearInterval(nextCmdIntervalId.current);
          nextCmdIntervalId.current = null;
        }
      }
    }, 50); // Check every 50ms

    return () => {
      clearInterval(checkInterval);
    };
  }, [cmdMove, config.publishRate, sendZeroCommand]);

  useEffect(() => {
    const tree = buildSettingsTree(config, topics);
    context.updatePanelSettingsEditor({
      actionHandler: settingsActionHandler,
      nodes: tree,
    });
    saveState(config);
  }, [config, context, saveState, settingsActionHandler, topics]);

  // We use a layout effect to setup render handling for our panel. We also setup some topic subscriptions.
  // 我们使用布局效果来设置面板的渲染处理。 我们还设置了一些主题订阅。
  useLayoutEffect(() => {
    // The render handler is run by the broader studio system during playback when your panel
    // 当您的面板在播放期间，渲染处理程序由更广泛的工作室系统运行
    // needs to render because the fields it is watching have changed. How you handle rendering depends on your framework.
    // 需要渲染，因为它正在观察的字段已经改变。 你如何处理渲染取决于你的框架。
    // You can only setup one render handler - usually early on in setting up your panel.
    // 您只能设置一个渲染处理程序 - 通常在设置面板的早期。
    //
    // Without a render handler your panel will never receive updates.
    // 如果没有渲染处理程序，您的面板将永远不会收到更新。
    //
    // The render handler could be invoked as often as 60hz during playback if fields are changing often.
    // 如果字段经常更改，则可以在播放期间以 60hz 的频率调用渲染处理程序。
    context.onRender = (renderState, done) => {
      // render functions receive a _done_ callback. You MUST call this callback to indicate your panel has finished rendering.
      // 渲染函数接收 _done_ 回调。 您必须调用此回调以指示您的面板已完成渲染。
      // Your panel will not receive another render callback until _done_ is called from a prior render. If your panel is not done
      // 在从先前的渲染调用 _done_ 之前，您的面板不会收到另一个渲染回调。 如果您的面板没有完成
      // rendering before the next render call, studio shows a notification to the user that your panel is delayed.
      // 在下一次渲染调用之前渲染，studio会向用户显示您的面板延迟的通知。

      // Set the done callback into a state variable to trigger a re-render.
      // 将完成的回调设置为状态变量以触发重新渲染。
      setRenderDone(() => done);

      // We may have new topics - since we are also watching for messages in the current frame, topics may not have changed
      // 我们可能有新的主题 - 因为我们也在关注当前帧中的消息，所以主题可能没有改变
      // It is up to you to determine the correct action when state has not changed.
      // 当状态没有改变时，由你来决定正确的动作。

      // Show only TwistStamped topics for better frame support
      setTopics(
        renderState.topics?.filter(({ schemaName }) => {
          return [
            TWIST_SCHEMA_STAMPED_ROS_1,
            TWIST_SCHEMA_STAMPED_ROS_2,
          ].includes(schemaName);
        }) ?? [],
      );

      // 更换主题颜色
      if (renderState.colorScheme) {
        setColorScheme(renderState.colorScheme);
      }
    };

    // After adding a render handler, you must indicate which fields from RenderState will trigger updates.
    // If you do not watch any fields then your panel will never render since the panel context will assume you do not want any updates.

    // tell the panel context that we care about any update to the _topic_ field of RenderState
    context.watch("topics");
    context.watch("colorScheme");
  }, [context, colorScheme, initNipple]);

  // invoke the done callback once the render is complete
  // 渲染完成后调用done回调
  useEffect(() => {
    renderDone?.();
  }, [renderDone]);

  return (
    <div style={{ 
      padding: "1rem", 
      display: "flex", 
      flexDirection: "column", 
      alignItems: "center",
      gap: "1rem",
      height: "100%",
      justifyContent: "center"
    }}>
      <div style={{ 
        display: "flex", 
        gap: "2rem", 
        alignItems: "center",
        flexWrap: "wrap",
        justifyContent: "center"
      }}>
        {/* First Joystick - Horizontal Movement */}
        <div style={{ 
          display: "flex", 
          flexDirection: "column", 
          alignItems: "center",
          gap: "0.5rem"
        }}>
          <div style={{ 
            fontSize: "14px", 
            fontWeight: "bold",
            color: colorScheme === "light" ? "#333" : "#fff"
          }}>
            Horizontal Movement
          </div>
          <div style={{ 
            fontSize: "12px", 
            color: colorScheme === "light" ? "#666" : "#ccc"
          }}>
            Forward/Back, Left/Right
          </div>
          <div 
            id="nipple_zone" 
            style={{ 
              width: "200px", 
              height: "200px", 
              border: `2px solid ${colorScheme === "light" ? "#333" : "#fff"}`,
              borderRadius: "50%",
              position: "relative",
              backgroundColor: colorScheme === "light" ? "#f5f5f5" : "#2a2a2a"
            }}
          ></div>
        </div>

        {/* Second Joystick - Altitude and Rotation */}
        <div style={{ 
          display: "flex", 
          flexDirection: "column", 
          alignItems: "center",
          gap: "0.5rem"
        }}>
          <div style={{ 
            fontSize: "14px", 
            fontWeight: "bold",
            color: colorScheme === "light" ? "#333" : "#fff"
          }}>
            Altitude & Rotation
          </div>
          <div style={{ 
            fontSize: "12px", 
            color: colorScheme === "light" ? "#666" : "#ccc"
          }}>
            Up/Down, Yaw
          </div>
          <div 
            id="nipple_zone2" 
            style={{ 
              width: "200px", 
              height: "200px", 
              border: `2px solid ${colorScheme === "light" ? "#0066cc" : "#00ccff"}`,
              borderRadius: "50%",
              position: "relative",
              backgroundColor: colorScheme === "light" ? "#f0f8ff" : "#1a2a3a"
            }}
          ></div>
        </div>
      </div>
      
      {/* Instructions */}
      <div style={{ 
        fontSize: "12px", 
        color: colorScheme === "light" ? "#666" : "#ccc",
        textAlign: "center",
        maxWidth: "600px"
      }}>
        <div style={{ marginBottom: "0.5rem" }}>
          <strong>Joystick Controls:</strong> Left = Horizontal, Right = Altitude & Yaw
        </div>
        <div>
          <strong>Keyboard Controls:</strong> W/S = Forward/Back, A/D = Left/Right, Q/E = Up/Down, Z/C = Yaw
        </div>
        <div style={{ marginTop: "0.5rem", fontSize: "10px", opacity: 0.8 }}>
          <strong>PX4 Body Frame (NED):</strong> X=North, Y=East, Z=Down
        </div>
      </div>
    </div>
  );
}

export function initExamplePanel(context: PanelExtensionContext): void {
  ReactDOM.render(<VirtualJoystickPanel context={context} />, context.panelElement);
}
