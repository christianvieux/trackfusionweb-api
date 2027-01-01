data "aws_iam_policy_document" "legacy_retirement_trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values = [format(
        "repo:%s@%s/%s@%s:environment:production-legacy-retirement",
        local.github_repository_parts[0], var.github_repository_owner_id,
        local.github_repository_parts[1], var.github_repository_id,
      )]
    }
  }
}

resource "aws_iam_role" "legacy_retirement" {
  name                 = "TrackFusionWeb-GitHub-Legacy-Retirement_Role"
  description          = "Applies the approved retirement plan for the original TrackFusionWeb EC2 host."
  assume_role_policy   = data.aws_iam_policy_document.legacy_retirement_trust.json
  max_session_duration = 3600
}

data "aws_iam_policy_document" "legacy_retirement" {
  source_policy_documents = [data.aws_iam_policy_document.terraform_state_apply.json]

  statement {
    sid = "VerifyLegacyResources"
    actions = [
      "ec2:DescribeAddresses",
      "ec2:DescribeInstanceAttribute",
      "ec2:DescribeInstances",
      "ec2:DescribeVolumes",
    ]
    resources = ["*"]
  }

  statement {
    sid       = "TerminateLegacyInstanceWithItsRootVolume"
    actions   = ["ec2:TerminateInstances"]
    resources = ["arn:aws:ec2:us-east-1:${var.aws_account_id}:instance/${local.legacy_api_instance_id}"]
  }

  statement {
    sid       = "ReleaseLegacyAddress"
    actions   = ["ec2:DisassociateAddress", "ec2:ReleaseAddress"]
    resources = ["arn:aws:ec2:us-east-1:${var.aws_account_id}:elastic-ip/eipalloc-05a010c0d1b4c9e79"]
  }

  # EC2 authorizes disassociation against the allocation and its launch interface.
  statement {
    sid       = "DisassociateLegacyAddressFromInterface"
    actions   = ["ec2:DisassociateAddress"]
    resources = ["arn:aws:ec2:us-east-1:${var.aws_account_id}:network-interface/eni-035349b85c3c408d9"]
  }

  statement {
    sid       = "DecryptLegacyRetirementPlan"
    actions   = ["kms:Decrypt"]
    resources = [aws_kms_key.terraform_plan_artifacts.arn]

    condition {
      test     = "StringEquals"
      variable = "kms:EncryptionContext:Repository"
      values   = [var.github_repository]
    }

    condition {
      test     = "StringEquals"
      variable = "kms:EncryptionContext:Purpose"
      values   = ["TerraformPlan"]
    }

    condition {
      test     = "StringEquals"
      variable = "kms:EncryptionContext:Operation"
      values   = ["retire-legacy-ec2"]
    }
  }
}

resource "aws_iam_policy" "legacy_retirement" {
  name        = "TrackFusionWeb-Legacy-Retirement_Policy"
  description = "Limits EC2 retirement to the original TrackFusionWeb instance and Elastic IP."
  policy      = data.aws_iam_policy_document.legacy_retirement.json
}

resource "aws_iam_role_policy_attachment" "legacy_retirement" {
  role       = aws_iam_role.legacy_retirement.name
  policy_arn = aws_iam_policy.legacy_retirement.arn
}
