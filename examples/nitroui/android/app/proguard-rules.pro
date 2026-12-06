# Strips @avasapp/agent-bridge-nitro's touch code from release builds.
-assumevalues class com.margelo.nitro.agentbridge.Gate {
  boolean active() return false;
}
