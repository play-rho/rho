/**
 * The compiler AST and checker types the analysis works on: the file-local
 * aliases the pre-split analysis.ts carried, now shared by the analysis
 * successors (see ./index.ts for the module surface).
 */

import type * as Compiler from "@play-rho/compiler";

// The AST and checker types this module works on, all type-only: nothing in
// this file references the compiler at run time (see the file header).
export type AssocUse = Compiler.AssocUse;
export type AssignStmt = Compiler.AssignStmt;
export type BinaryExpr = Compiler.BinaryExpr;
export type BlockExpr = Compiler.BlockExpr;
export type CallExpr = Compiler.CallExpr;
export type CheckResult = Compiler.CheckResult;
export type CommentToken = Compiler.CommentToken;
export type ConstDecl = Compiler.ConstDecl;
export type Diagnostic = Compiler.Diagnostic;
export type DiagnosticData = Compiler.DiagnosticData;
export type DestructurePattern = Compiler.DestructurePattern;
export type EnumDecl = Compiler.EnumDecl;
export type EnumDef = Compiler.EnumDef;
export type EnumVariant = Compiler.EnumVariant;
export type Expr = Compiler.Expr;
export type ExprStmt = Compiler.ExprStmt;
export type ExternDecl = Compiler.ExternDecl;
export type ExternTypeDecl = Compiler.ExternTypeDecl;
export type FnDecl = Compiler.FnDecl;
export type IfExpr = Compiler.IfExpr;
export type SliceExpr = Compiler.SliceExpr;
export type ForStmt = Compiler.ForStmt;
export type FnSignature = Compiler.FnSignature;
export type IdentExpr = Compiler.IdentExpr;
export type ImplDecl = Compiler.ImplDecl;
export type LetStmt = Compiler.LetStmt;
export type Module = Compiler.Module;
export type ConstParamDecl = Compiler.ConstParamDecl;
export type Param = Compiler.Param;
export type PathExpr = Compiler.PathExpr;
export type Pattern = Compiler.Pattern;
export type ProjectModuleInfo = Compiler.ProjectModuleInfo;
export type RhoType = Compiler.RhoType;
/** The compiler's half-open source offset pair, re-exported for the service APIs. */
export type Span = Compiler.Span;
export type Stmt = Compiler.Stmt;
export type StructDecl = Compiler.StructDecl;
export type StructDef = Compiler.StructDef;
export type StructField = Compiler.StructField;
export type Token = Compiler.Token;
export type TraitDecl = Compiler.TraitDecl;
export type TraitMethodSig = Compiler.TraitMethodSig;
export type TypeExpr = Compiler.TypeExpr;
export type TypeParamBound = Compiler.TypeParamBound;
export type VariantLayout = Compiler.VariantLayout;
export type VariantPat = Compiler.VariantPat;


/**
 * The compiler functions the analysis needs at run time. Everything else in
 * this module works on the materialized AST and check tables only.
 */
export type AnalysisCompiler = Pick<typeof Compiler, "tokenize" | "check" | "parse" | "scanComments">;
