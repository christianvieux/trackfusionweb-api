import { checkLegacyRetirementLive, legacyRetirementChanges } from "./retireLegacyEc2.js";
import { analyzeTerraformPlan } from "./terraformDeployment.js";

const instanceId = "i-003f490e99fd1054d";
const volumeId = "vol-0044e24de6e333a99";
const allocationId = "eipalloc-05a010c0d1b4c9e79";
const associationId = "eipassoc-0181d6683ea962603";
const interfaceId = "eni-035349b85c3c408d9";
const rootDevice = "/dev/sda1";
const approvedAddresses = ["aws_instance.api", "aws_eip.api", "aws_eip_association.api"];

function deletion(address, before) {
  return { address, type: address.split(".")[0], mode: "managed", change: { actions: ["delete"], before, after: null } };
}

function retirementPlan() {
  return {
    complete: true,
    errored: false,
    resource_changes: [
      deletion("aws_instance.api", {
        id: instanceId,
        root_block_device: [{ volume_id: volumeId, device_name: rootDevice, delete_on_termination: true }],
        ebs_block_device: [],
        ephemeral_block_device: [],
        network_interface: [],
        primary_network_interface_id: interfaceId,
        force_destroy: false,
        disable_api_termination: false,
      }),
      deletion("aws_eip.api", {
        id: allocationId,
        allocation_id: allocationId,
        association_id: associationId,
        instance: instanceId,
        network_interface: interfaceId,
      }),
      deletion("aws_eip_association.api", {
        id: associationId,
        allocation_id: allocationId,
        instance_id: instanceId,
        network_interface_id: interfaceId,
      }),
    ],
    resource_drift: [{ address: "aws_instance.api" }],
    output_changes: { api_instance_id: { actions: ["update"], before: instanceId, after: null } },
  };
}

function liveLegacy() {
  const instance = {
    InstanceId: instanceId,
    State: { Name: "stopped" },
    RootDeviceName: rootDevice,
    BlockDeviceMappings: [{ DeviceName: rootDevice, Ebs: { VolumeId: volumeId, DeleteOnTermination: true } }],
    NetworkInterfaces: [{ NetworkInterfaceId: interfaceId, Attachment: { DeleteOnTermination: true } }],
  };
  return {
    "describe-instances": { Reservations: [{ Instances: [instance] }] },
    "describe-volumes": {
      Volumes: [{ VolumeId: volumeId, Attachments: [{ InstanceId: instanceId, Device: rootDevice, State: "attached" }] }],
    },
    "describe-addresses": {
      Addresses: [{ AllocationId: allocationId, AssociationId: associationId, InstanceId: instanceId, NetworkInterfaceId: interfaceId }],
    },
    "describe-instance-attribute": { DisableApiTermination: { Value: false } },
  };
}

test("accepts the exact legacy retirement only at the retirement gate", () => {
  const plan = retirementPlan();
  expect(legacyRetirementChanges(plan)).toEqual(approvedAddresses);
  expect(analyzeTerraformPlan(plan)).toMatchObject({ safe: false, counts: { delete: 3 } });
});

test.each([
  ["a replacement", (plan) => { plan.resource_changes[0].change.actions.push("create"); }],
  ["an unrelated deletion", (plan) => { plan.resource_changes.push(deletion("aws_kms_key.production", { id: "key" })); }],
  ["an update", (plan) => { plan.resource_changes[0].change.actions = ["update"]; }],
  ["a state move", (plan) => { plan.resource_changes[0].previous_address = "aws_instance.moved"; }],
  ["state-only removal", (plan) => { plan.resource_changes[0].change.actions = ["forget"]; }],
  ["the PHM instance", (plan) => { plan.resource_changes[0].change.before.id = "i-03837b6290c9d7243"; }],
  ["another root volume", (plan) => { plan.resource_changes[0].change.before.root_block_device[0].volume_id = "vol-other"; }],
  ["a root volume that would survive termination", (plan) => { plan.resource_changes[0].change.before.root_block_device[0].delete_on_termination = false; }],
  ["a force-termination setting", (plan) => { plan.resource_changes[0].change.before.force_destroy = true; }],
  ["another allocation", (plan) => { plan.resource_changes[1].change.before.id = "eipalloc-other"; }],
  ["another association", (plan) => { plan.resource_changes[2].change.before.id = "eipassoc-other"; }],
  ["an association pointing elsewhere", (plan) => { plan.resource_changes[2].change.before.network_interface_id = "eni-other"; }],
  ["an incomplete plan", (plan) => { plan.complete = false; }],
  ["a Terraform action", (plan) => { plan.action_invocations = [{}]; }],
  ["unrelated drift", (plan) => { plan.resource_drift.push({ address: "aws_s3_bucket.audio" }); }],
  ["an unrelated state output change", (plan) => { plan.output_changes.audio_bucket_name = { actions: ["delete"], after: null }; }],
])("blocks retirement when the plan contains %s", (_name, mutate) => {
  const plan = retirementPlan();
  mutate(plan);
  expect(() => legacyRetirementChanges(plan)).toThrow();
});

test("checks the live host, volume, and IP before apply", () => {
  const live = liveLegacy();
  expect(() => checkLegacyRetirementLive(approvedAddresses, (operation) => live[operation])).not.toThrow();
  live["describe-instances"].Reservations[0].Instances[0].BlockDeviceMappings.push({ DeviceName: "/dev/sdg" });
  expect(() => checkLegacyRetirementLive(approvedAddresses, (operation) => live[operation])).toThrow("root volume");
});

test("can finish after disassociation when the same allocation is still present and detached", () => {
  const plan = retirementPlan();
  plan.resource_changes.pop();
  plan.resource_changes[1].change.before = { id: allocationId, allocation_id: allocationId };
  const changes = legacyRetirementChanges(plan);
  const live = liveLegacy();
  expect(() => checkLegacyRetirementLive(changes, (operation) => live[operation])).toThrow("Elastic IP");
  live["describe-addresses"].Addresses = [{ AllocationId: allocationId }];
  expect(() => checkLegacyRetirementLive(changes, (operation) => live[operation])).not.toThrow();
});

test("only verifies retirement when the root volume and allocation are absent", () => {
  const live = liveLegacy();
  live["describe-instances"].Reservations[0].Instances[0].State.Name = "terminated";
  expect(() => checkLegacyRetirementLive([], (operation) => live[operation])).toThrow("root volume exists");
  live["describe-volumes"].Volumes = [];
  expect(() => checkLegacyRetirementLive([], (operation) => live[operation])).toThrow("Elastic IP exists");
  live["describe-addresses"].Addresses = [];
  expect(() => checkLegacyRetirementLive([], (operation) => live[operation])).not.toThrow();
});
