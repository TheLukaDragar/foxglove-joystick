# Foxglove Dual Joystick Drone Control

This extension adds dual virtual joysticks to Foxglove Studio for controlling drones, similar to QGroundControl's interface. The left joystick handles horizontal movement (forward/back, left/right) while the right joystick controls altitude and yaw rotation. It publishes `geometry_msgs/Twist` messages to your ROS topic with configurable speed limits and publish rates. Perfect for drone operators who want precise 6DOF control directly in their Foxglove workspace.

![img](./img.png)

## Installation

```bash
npm install
npm run local-install
```

Restart Foxglove Studio and add the Virtual Joystick panel to your layout.