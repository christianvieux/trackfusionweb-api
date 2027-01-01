import { execFileSync } from "node:child_process";

export const LEGACY_RETIREMENT = "retire-legacy-ec2";

const INSTANCE = "aws_instance.api";
const ADDRESS = "aws_eip.api";
const ASSOCIATION = "aws_eip_association.api";
const INSTANCE_ID = "i-003f490e99fd1054d";
const ROOT_VOLUME_ID = "vol-0044e24de6e333a99";
const ROOT_DEVICE = "/dev/sda1";
const ALLOCATION_ID = "eipalloc-05a010c0d1b4c9e79";
const ASSOCIATION_ID = "eipassoc-0181d6683ea962603";
const INTERFACE_ID = "eni-035349b85c3c408d9";
const APPROVED_IDS = new Map([
  [INSTANCE, INSTANCE_ID],
  [ADDRESS, ALLOCATION_ID],
  [ASSOCIATION, ASSOCIATION_ID],
]);
const RETIRED_OUTPUTS = new Set(["api_instance_id", "api_public_ip", "api_dns_a_record"]);

function hasOnlyAction(change, action) {
  return Array.isArray(change?.actions) && change.actions.length === 1 && change.actions[0] === action;
}

function verifyPlannedInstance(instance) {
  const root = instance.root_block_device?.[0];
  if (instance.root_block_device?.length !== 1 || root.volume_id !== ROOT_VOLUME_ID
    || root.device_name !== ROOT_DEVICE || root.delete_on_termination !== true
    || instance.ebs_block_device?.length !== 0 || instance.ephemeral_block_device?.length !== 0
    || instance.primary_network_interface_id !== INTERFACE_ID || instance.network_interface?.length !== 0
    || instance.force_destroy !== false || instance.disable_api_termination !== false
    || instance.instance_lifecycle || instance.spot_instance_request_id) {
    throw new Error("Legacy instance must have only its approved root volume and launch interface, without force termination");
  }
}

function verifyPlannedAddress(address, associated) {
  if (address.allocation_id !== ALLOCATION_ID || (associated
    ? address.association_id !== ASSOCIATION_ID || address.instance !== INSTANCE_ID
      || address.network_interface !== INTERFACE_ID
    : address.association_id || address.instance || address.network_interface)) {
    throw new Error("Legacy Elastic IP allocation or attachment differs from the approved plan");
  }
}

export function legacyRetirementChanges(plan) {
  if (plan?.complete !== true || plan.errored !== false || !Array.isArray(plan.resource_changes)
    || plan.deferred_changes?.length || plan.action_invocations?.length) {
    throw new Error("Legacy retirement requires a complete Terraform plan without deferred changes or actions");
  }
  for (const drift of plan.resource_drift ?? []) {
    if (!APPROVED_IDS.has(drift.address)) {
      throw new Error("Unrelated resource drift must be resolved before legacy retirement");
    }
  }
  for (const [name, change] of Object.entries(plan.output_changes ?? {})) {
    if (hasOnlyAction(change, "no-op")) continue;
    if (!RETIRED_OUTPUTS.has(name) || change.after !== null || change.after_unknown === true
      || !(hasOnlyAction(change, "update") || hasOnlyAction(change, "delete"))) {
      throw new Error("Legacy retirement can only clear the retired EC2 outputs");
    }
  }

  const selected = new Map();
  const seen = new Set();
  for (const { address, change, mode, previous_address, deposed } of plan.resource_changes) {
    if (previous_address || deposed || change?.importing || seen.has(address)) {
      throw new Error("Legacy retirement cannot move, import, or change a deposed resource");
    }
    seen.add(address);
    if (hasOnlyAction(change, "no-op")) continue;
    if (mode !== "managed" || !hasOnlyAction(change, "delete") || change.after !== null
      || !APPROVED_IDS.has(address) || change.before?.id !== APPROVED_IDS.get(address)) {
      throw new Error("Legacy retirement can only delete the approved EC2 instance, address, and association");
    }
    selected.set(address, change.before);
  }

  if (selected.has(INSTANCE)) verifyPlannedInstance(selected.get(INSTANCE));
  if (selected.has(ASSOCIATION)) {
    const association = selected.get(ASSOCIATION);
    if (!selected.has(ADDRESS) || !selected.has(INSTANCE) || association.allocation_id !== ALLOCATION_ID
      || association.instance_id !== INSTANCE_ID || association.network_interface_id !== INTERFACE_ID) {
      throw new Error("Legacy association must connect the approved allocation to the approved instance interface");
    }
  }
  if (selected.has(ADDRESS)) verifyPlannedAddress(selected.get(ADDRESS), selected.has(ASSOCIATION));
  return [...selected.keys()];
}

function readEc2(operation, ...args) {
  try {
    const result = execFileSync("aws", ["ec2", operation, ...args, "--region", "us-east-1", "--output", "json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 25_000,
    });
    return JSON.parse(result);
  } catch {
    throw new Error(`Unable to verify legacy EC2 metadata with ${operation}`);
  }
}

export function checkLegacyRetirementLive(changes, read = readEc2) {
  const [instance] = read("describe-instances", "--filters", `Name=instance-id,Values=${INSTANCE_ID}`)
    .Reservations.flatMap(({ Instances }) => Instances);
  const [volume] = read("describe-volumes", "--filters", `Name=volume-id,Values=${ROOT_VOLUME_ID}`).Volumes;
  const [address] = read("describe-addresses", "--filters", `Name=allocation-id,Values=${ALLOCATION_ID}`).Addresses;

  if (changes.includes(INSTANCE)) {
    const root = instance?.BlockDeviceMappings?.[0];
    const network = instance?.NetworkInterfaces?.[0];
    const attachment = volume?.Attachments?.[0];
    if (instance?.InstanceId !== INSTANCE_ID || instance.State?.Name !== "stopped"
      || instance.RootDeviceName !== ROOT_DEVICE || instance.BlockDeviceMappings?.length !== 1
      || root.DeviceName !== ROOT_DEVICE || root.Ebs?.VolumeId !== ROOT_VOLUME_ID
      || root.Ebs.DeleteOnTermination !== true || volume?.VolumeId !== ROOT_VOLUME_ID
      || volume.Attachments?.length !== 1 || attachment.InstanceId !== INSTANCE_ID
      || attachment.Device !== ROOT_DEVICE || attachment.State !== "attached"
      || instance.NetworkInterfaces?.length !== 1 || network.NetworkInterfaceId !== INTERFACE_ID
      || network.Attachment?.DeleteOnTermination !== true) {
      throw new Error("Live EC2 instance, root volume, or launch interface differs from the approved stopped host");
    }
    if (read("describe-instance-attribute", "--instance-id", INSTANCE_ID, "--attribute", "disableApiTermination")
      .DisableApiTermination?.Value !== false) {
      throw new Error("Legacy instance termination protection must remain as reviewed");
    }
  } else if ((instance && instance.State?.Name !== "terminated") || volume) {
    throw new Error("Legacy instance or root volume exists outside the approved changes");
  }

  if (changes.includes(ADDRESS)) {
    if (address?.AllocationId !== ALLOCATION_ID || (changes.includes(ASSOCIATION)
      ? address.AssociationId !== ASSOCIATION_ID || address.InstanceId !== INSTANCE_ID
        || address.NetworkInterfaceId !== INTERFACE_ID
      : address.AssociationId || address.InstanceId || address.NetworkInterfaceId)) {
      throw new Error("Live Elastic IP allocation or association differs from the approved changes");
    }
  } else if (address) {
    throw new Error("Legacy Elastic IP exists outside the approved changes");
  }
}
